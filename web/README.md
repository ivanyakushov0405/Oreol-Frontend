# Oreol web

## RANC microphone noise suppression

The frontend installs `ranc-web` from the archive in `vendor/`. To enable it,
place a distribution-cleared NC Med v7 RANC v1 model at
`web/public/models/nc-med.ranc` from the repository root before starting Vite or
building the Docker image. Restart the dev server if the file is added while it
is running. Vite serves the model at `/models/nc-med.ranc`.

The browser downloads the model when microphone processing starts. Anyone
with access to the site can download this file. Keep research weights out of
the public directory and the Docker build context.

The web build runs without a model. If the browser cannot load or run RANC,
the microphone continues through Oreol's existing audio processor.

The voice settings provide a RANC switch, enabled by default when the model
is present. Automatic sensitivity bypasses the manual input threshold.
In manual mode the gate measures the signal after RANC and input gain. The
microphone test uses the same processing as calls.
The RANC status in voice settings reflects the microphone test while it is
running and the call microphone at other times. If RANC cannot start, the
status reports the failing stage and available browser error while standard
microphone processing stays in use.
