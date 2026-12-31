# Notice

`dsh-voice-enhance` is an independent, third-party plugin. No source files from
DeepSeek Harness or its official voice input packages were copied into this
project.

The plugin interacts with the installed DeepSeek Harness through its documented
extension surfaces: the `speech` Remote (`catalog`/`follow`/`transcribe`), the
`speechToText` provider registry, the plugin-page `plugins.bundle.config` slot,
the composer `conversation.input.activity` slot, the `useInput` selector, and
`inputActions.captureInsertion`/`insertText`. It reads and writes volatile
plugin configuration through the shared config forms service and reads the
official `ui-conversation` busy-send preference. The recording, WAV encoding,
OpenAI-compatible request encoding, UI, retry state machine, and recording-send
flow are original implementations written for this project.

The official DeepSeek Harness packages that this plugin runs alongside are
distributed under their own licenses (the voice input packages are MIT). They
remain separately installed and are not modified by this project.

The product name "DeepSeek Harness" is used only to describe compatibility and
does not imply endorsement by DeepSeek.
