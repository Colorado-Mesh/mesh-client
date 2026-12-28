# mesh-client quantlinks sidecar

The sidecar owns the quantlinks application access key, personal device
decryption key, installed owner-signed grant, and typed protocol operations.
Electron main starts it with `--state-dir <userData>/quantlinks` and sends one
bounded JSON command per line over stdin; responses are one JSON line on
stdout. Renderer processes never receive keys, grants, or raw credentials.

Supported commands:

- `initialize`, `status`
- `pairingBegin`, `remotePairingBegin`, `pairingPoll`
- `listResources`, `applyChange`
- `listObjects`, `downloadSave` (application-selected destination only)

Protection mode is returned from the object's envelope (`personal-endpoint`
vs `service-terminated`). A personal object is decrypted locally with this
device's content key; the sidecar never asks a relay for plaintext.
