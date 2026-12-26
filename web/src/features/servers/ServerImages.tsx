import type { Ref } from 'react';
import type { Server } from '../../shared/model';
import { DEFAULT_IMAGE_FRAMING, FramedImage } from '../../shared/ui/Avatar';

export function ServerBanner({ server, className = 'banner', imageRef }: {
  server: Pick<Server, 'banner' | 'bannerGradient' | 'gradient' | 'bannerFraming'>;
  className?: string;
  imageRef?: Ref<HTMLImageElement>;
}) {
  return <div className={`server-banner ${className}`} style={{ background: server.bannerGradient ?? server.gradient }} aria-hidden="true">
    {server.banner && <FramedImage src={server.banner} framing={server.bannerFraming ?? DEFAULT_IMAGE_FRAMING} imageRef={imageRef} />}
  </div>;
}

export function ServerAvatarPhoto({ server, imageRef }: {
  server?: Pick<Server, 'avatar' | 'avatarFraming'>; imageRef?: Ref<HTMLImageElement>;
}) {
  return server?.avatar && server.avatarFraming ? <span className="server-avatar-crop" aria-hidden="true">
    <FramedImage src={server.avatar} framing={server.avatarFraming} imageRef={imageRef} />
  </span> : null;
}
