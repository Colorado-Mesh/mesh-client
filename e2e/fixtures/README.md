# Notification audio fixture

`notification-long.flac` contains 60 seconds of synthetic silence at 8 kHz, mono.
It is small enough to pass the encoded-byte limit but must be rejected before
Web Audio allocates a fully decoded buffer.

Regenerate from the repository root with FFmpeg:

```sh
ffmpeg -f lavfi -i anullsrc=channel_layout=mono:sample_rate=8000 -t 60 -c:a flac -metadata_header_padding 0 e2e/fixtures/notification-long.flac
```

# Fake TCP radios

`meshtastic-tcp-radio.ts` and `meshcore-radio.ts` start a loopback TCP server that speaks enough of
each companion protocol to connect. Besides the chat helpers they expose connection-test controls:

- `acceptedConnections` / `openConnections`: count sockets so a test can prove a reconnect happened
  (or did not happen after a manual disconnect).
- `dropConnections()`: destroy every client socket while the listener keeps accepting.
- `stopListening()` / `resumeListening()`: refuse connections, then listen again on the **same port**
  (a power-cycled radio). `close()` is safe after either.

Used by `e2e/connection-smoke.spec.ts` and the packaged smoke in `e2e/packaged-artifact.spec.ts`.
The MeshCore fake never answers the self-telemetry probe, so its init burst settles only after that
timeout; the smoke waits for it before dropping the socket.
