# Paradev Windows QoL history

The [QoL branch](https://github.com/LimpingNinja/paradev-windows/tree/Paradev-windows-QoL) adds optional features to [Paradev Windows](https://github.com/LimpingNinja/paradev-windows/tree/main). Each entry links to a standalone branch and the exact commit included here. Use the commit to apply just that feature to a compatible checkout.

## Windows QoL · desktop-v2.0.16

### Devin Code Native Chat Implementation

Run Devin in a chat pane, choose a compatible Fusion lead and sidekick, and check daily and weekly quota from the sidebar. This update also connects enabled Paradev plugin tools to both Devin and Muse chats.

- [Feature guide and five screenshots](QoL-Features/DevinCode/README.md)
- [Standalone branch `feat/devin-chat`](https://github.com/LimpingNinja/paradev-windows/tree/feat/devin-chat) · [Implementation `a02fac65e3`](https://github.com/LimpingNinja/paradev-windows/commit/a02fac65e3267e2a6e16e6d122d1fd9742e43ab8) · [Changes from the QoL baseline](https://github.com/LimpingNinja/paradev-windows/compare/693264bf92c888a7fc654ce243a37d5aeb492d6a...a02fac65e3267e2a6e16e6d122d1fd9742e43ab8)
- [QoL merge `b0b8ec1c11`](https://github.com/LimpingNinja/paradev-windows/commit/b0b8ec1c113d64f7340a5b4c5566000283ecc0d2) · [Windows builds and release notes](https://github.com/LimpingNinja/paradev-windows/releases)

The Devin commit builds on the [QoL revision with Muse](https://github.com/LimpingNinja/paradev-windows/commit/693264bf92c888a7fc654ce243a37d5aeb492d6a). The guide explains how to apply it to a compatible checkout.

### Muse Code Native Chat Implementation

Ask Muse about a project, review its commands before they run, and keep the conversation open beside the files you’re editing. The model picker, Agents settings, and sidebar now show Muse models, reasoning levels, and subscription usage.

- [Feature guide and screenshots](QoL-Features/MuseCode/README.md)
- [Standalone branch `feat/muse-chat`](https://github.com/LimpingNinja/paradev-windows/tree/feat/muse-chat) · [Implementation `42db77fdb3`](https://github.com/LimpingNinja/paradev-windows/commit/42db77fdb32bd2ed43da55960018b09062662d9a) · [Changes from the Windows baseline](https://github.com/LimpingNinja/paradev-windows/compare/3003fd059eaa0415c00960a4eaf687171aada6e4...42db77fdb32bd2ed43da55960018b09062662d9a)
- [QoL merge `e2621e3e9b`](https://github.com/LimpingNinja/paradev-windows/commit/e2621e3e9b2199ababb93caac137e41db99fe975) · [Windows builds and release notes](https://github.com/LimpingNinja/paradev-windows/releases)
