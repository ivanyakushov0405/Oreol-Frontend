import asyncio
import json
import time
from datetime import timedelta

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from livekit import api

from backend.accounts.auth import current_user, unauthorized, user_by_token
from backend.core.config import LK_API_KEY, LK_API_SECRET, LK_API_URL, LK_SERVER_URL
from backend.core.database import db, member_server, member_voice, voice_restrictions

from backend.voice.direct_calls import calls, rooms

router = APIRouter()

VOICE_STARTED_ATTRIBUTE = "voiceStartedAt"
NON_MIC_SOURCES = ["camera", "screen_share", "screen_share_audio"]


def participant_voice_start(participant) -> int | None:
    joined = participant.joined_at * 1000 or participant.joined_at_ms
    try:
        started = int(participant.attributes.get(VOICE_STARTED_ATTRIBUTE, "0"))
    except (TypeError, ValueError):
        started = 0
    return min((value for value in (joined, started) if value > 0), default=None)

def track_source(track) -> int:
    """LiveKit track source (protobuf enum, an int): 1 camera, 2 microphone, 3 screen."""
    try:
        return int(getattr(track, "source", 0) or 0)
    except (TypeError, ValueError):
        return 0


def live_tracks(participant, source: int) -> list:
    return [t for t in getattr(participant, "tracks", []) if track_source(t) == source]


def is_participant_muted(participant) -> bool:
    # No microphone track, or a muted one, means the microphone is off.
    mics = live_tracks(participant, 2)
    return not mics or all(getattr(t, "muted", False) for t in mics)


def has_live_track(participant, source: int) -> bool:
    return any(not getattr(t, "muted", False) for t in live_tracks(participant, source))


def is_participant_deafened(participant) -> bool:
    try:
        return bool(json.loads(participant.metadata or "{}").get("deafened"))
    except (ValueError, AttributeError):
        return False

# Who is in each voice room, via the LiveKit API: {room: [participant]}. A room LiveKit fails on comes back empty.
async def rooms_participants(room_names: list[str]) -> dict[str, list]:
    out: dict[str, list] = {name: [] for name in room_names}
    if not LK_API_KEY or not LK_API_SECRET or not room_names:
        return out
    lk_api = None
    try:
        lk_api = api.LiveKitAPI(LK_API_URL, LK_API_KEY, LK_API_SECRET)
        for name in room_names:
            try:
                results = await lk_api.room.list_participants(api.ListParticipantsRequest(room=name))
            except Exception as e:
                print(f"Error fetching participants of {name}: {e}")
                continue
            session_start = min(
                (start for p in results.participants if (start := participant_voice_start(p)) is not None),
                default=None,
            )
            out[name] = [
                {
                    "identity": p.identity,
                    "name": p.name or p.identity,
                    "isMuted": is_participant_muted(p),
                    "deafened": is_participant_deafened(p),
                    "serverMuted": not p.permission.can_publish or (
                        bool(p.permission.can_publish_sources) and api.TrackSource.MICROPHONE not in p.permission.can_publish_sources
                    ),
                    "serverDeafened": not p.permission.can_subscribe,
                    "camera": has_live_track(p, 1),
                    "screen": has_live_track(p, 3),
                    "startedAt": session_start,
                    # device type comes from the token attribute (phone icon next to the name)
                    "mobile": p.attributes.get("device") == "mobile",
                }
                for p in results.participants
            ]
    except Exception as e:
        print(f"Error fetching participants: {e}")
    finally:
        if lk_api:
            await lk_api.aclose()
    return out


async def room_participant_counts(room_names: list[str]) -> dict[str, int]:
    if not LK_API_KEY or not LK_API_SECRET or not room_names:
        return {}
    try:
        async with api.LiveKitAPI(LK_API_URL, LK_API_KEY, LK_API_SECRET) as lk:
            rooms = await asyncio.wait_for(lk.room.list_rooms(api.ListRoomsRequest(names=room_names)), timeout=2)
            return {room.name: room.num_participants for room in rooms.rooms}
    except asyncio.TimeoutError:
        return {}
    except Exception as e:
        print(f"Error fetching voice room counts: {e}")
        return {}


async def voice_identity_present(room: str, identity: str) -> bool | None:
    if not LK_API_KEY or not LK_API_SECRET:
        return None
    try:
        async with api.LiveKitAPI(LK_API_URL, LK_API_KEY, LK_API_SECRET) as lk:
            await lk.room.get_participant(api.RoomParticipantIdentity(room=room, identity=identity))
        return True
    except api.TwirpError as exc:
        if exc.code == api.TwirpErrorCode.NOT_FOUND:
            return False
        print(f"voice membership check {room}: {exc}")
    except Exception as exc:
        print(f"voice membership check {room}: {exc}")
    return None


async def close_voice_room(room_name: str):
    """Ends a LiveKit room: everyone in it is disconnected (a deleted voice channel)."""
    if not LK_API_KEY or not LK_API_SECRET:
        return
    lk_api = None
    try:
        lk_api = api.LiveKitAPI(LK_API_URL, LK_API_KEY, LK_API_SECRET)
        await lk_api.room.delete_room(api.DeleteRoomRequest(room=room_name))
    except Exception as e:
        print(f"voice room close {room_name}: {e}")
    finally:
        if lk_api:
            await lk_api.aclose()

@router.post("/api/token")
async def api_token(request: Request):
    if not LK_API_KEY or not LK_API_SECRET:
        return JSONResponse({"error": "LiveKit не настроен на сервере"}, status_code=503)
    row = current_user(request)
    if not row:
        return unauthorized()
    data = await request.json()
    username = row["username"]
    muted = deafened = False
    if str(data.get("server") or "").startswith("call-"):
        call = calls.get(row["id"])
        if not call or call.id != data["server"] or call.room != data.get("channel"):
            return JSONResponse({"error": "Звонок завершён"}, status_code=403)
        room = call.id
    else:
        conn = db()
        channel = member_voice(conn, row["id"], str(data.get("server") or ""), str(data.get("channel") or "") or None)
        if channel:
            muted, deafened = voice_restrictions(conn, channel["server_id"], row["id"])
        conn.close()
        if not channel:
            return JSONResponse({"error": "Голосовой канал не найден"}, status_code=403)
        room = channel["lk_room"]
    attributes = {"device": "mobile" if data.get("device") == "mobile" else "desktop"}
    # A reload can replace a participant that is still in the room. Carry its session start only while it exists.
    if data.get("resume") is True and not room.startswith("call-"):
        try:
            async with api.LiveKitAPI(LK_API_URL, LK_API_KEY, LK_API_SECRET) as lk:
                previous = await lk.room.get_participant(api.RoomParticipantIdentity(room=room, identity=username))
            started = participant_voice_start(previous)
            if started is not None:
                attributes[VOICE_STARTED_ATTRIBUTE] = str(started)
        except Exception:
            pass
        conn = db()
        channel = member_voice(conn, row["id"], channel["server_id"], channel["room"])
        if channel:
            muted, deafened = voice_restrictions(conn, channel["server_id"], row["id"])
        conn.close()
        if not channel:
            return JSONResponse({"error": "Голосовой канал не найден"}, status_code=403)
    grant = api.VideoGrants(
        room_join=True,
        room=room,
        can_publish=True,
        can_subscribe=not deafened,
        can_publish_sources=NON_MIC_SOURCES if muted else None,
        can_update_own_metadata=True,  # the "deafened" flag travels in participant metadata
    )
    access = (
        api.AccessToken(LK_API_KEY, LK_API_SECRET)
        .with_identity(username)
        .with_name(username)
        .with_grants(grant)
        .with_attributes(attributes)
    )
    if not room.startswith("call-"):
        access.with_ttl(timedelta(minutes=2))
    token = access.to_jwt()
    VOICE_TOKEN_AT[username] = time.time()
    return {"token": token, "url": LK_SERVER_URL, "room": room, "serverTime": int(time.time() * 1000)}


# Tab closed while in voice. The client sends no "leave" on unload (so a reload keeps you in the channel),
# and LiveKit keeps a dropped participant for a long time. The page sends a beacon instead, and if the same user
# does not reconnect within VOICE_LEAVE_GRACE seconds they are removed from the room.
VOICE_LEAVE_GRACE = 15
VOICE_TOKEN_AT: dict[str, float] = {}


async def disconnect_voice_participant(username: str, rooms: list[str]) -> bool:
    if not rooms or not LK_API_KEY or not LK_API_SECRET:
        return True
    complete = True
    try:
        async with api.LiveKitAPI(LK_API_URL, LK_API_KEY, LK_API_SECRET) as lk:
            for room in set(rooms):
                try:
                    await lk.room.remove_participant(api.RoomParticipantIdentity(room=room, identity=username))
                except api.TwirpError as exc:
                    if exc.code != api.TwirpErrorCode.NOT_FOUND:
                        complete = False
                        print(f"voice drop {username}@{room}: {exc}")
                except Exception as exc:
                    complete = False
                    print(f"voice drop {username}@{room}: {exc}")
    except Exception as exc:
        print(f"voice drop {username}: {exc}")
        return False
    return complete


async def drop_voice_later(username: str, room: str, since: float):
    await asyncio.sleep(VOICE_LEAVE_GRACE)
    if VOICE_TOKEN_AT.get(username, 0) > since:
        return  # reloaded: already back
    await disconnect_voice_participant(username, [room])


@router.post("/api/voice/leaving")
async def api_voice_leaving(request: Request):
    """Beacon from the page (navigator.sendBeacon): no custom headers; the cookie authenticates, older builds put the token in the body."""
    if not LK_API_KEY or not LK_API_SECRET:
        return {"ok": False}
    try:
        data = json.loads((await request.body()) or b"{}")
    except ValueError:
        return JSONResponse({"error": "bad body"}, status_code=400)
    row = current_user(request) or user_by_token(str(data.get("auth") or ""))
    if not row:
        return unauthorized()
    conn = db()
    channel = member_voice(conn, row["id"], str(data.get("server") or ""), str(data.get("channel") or "") or None)
    conn.close()
    if not channel:
        return JSONResponse({"error": "Голосовой канал не найден"}, status_code=403)
    asyncio.create_task(drop_voice_later(row["username"], channel["lk_room"], time.time()))
    return {"ok": True}


@router.get("/api/voice/direct-participants/{room}")
async def direct_participants(room: str, request: Request):
    user = current_user(request)
    if not user:
        return unauthorized()
    call = rooms.get(room)
    if not call or user["id"] not in call.names:
        return JSONResponse({"participants": []}, headers={"Cache-Control": "no-store"})
    found = await rooms_participants([call.id])
    peer_id = call.peer(user["id"])
    participants = [
        participant for participant in found[call.id]
        if participant["identity"] == call.names[peer_id]
    ] if rooms.get(room) is call and peer_id in call.sockets else []
    return JSONResponse({"participants": participants}, headers={"Cache-Control": "no-store"})


@router.get("/api/voice/participants")
async def api_voice_participants(request: Request, server: str = "rg"):
    row = current_user(request)
    if not row:
        return unauthorized()
    conn = db()
    srv = member_server(conn, row["id"], server)
    voices = (
        conn.execute("SELECT room, lk_room FROM channels WHERE server_id = ? AND kind = 'voice'", (server,)).fetchall()
        if srv
        else []
    )
    conn.close()
    if not srv:
        return JSONResponse({"error": "unknown server"}, status_code=400)
    found = await rooms_participants([v["lk_room"] for v in voices])
    rooms = {v["room"]: found.get(v["lk_room"], []) for v in voices}
    # "participants" is everyone on the server, for the server icon's count.
    return {"participants": [p for people in rooms.values() for p in people], "rooms": rooms, "serverTime": int(time.time() * 1000)}
