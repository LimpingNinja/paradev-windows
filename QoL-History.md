# Paradev Windows QoL history

[Windows QoL](https://github.com/LimpingNinja/paradev-windows/tree/Paradev-windows-QoL) includes the [Windows port](https://github.com/LimpingNinja/paradev-windows/tree/feat/windows) and both chat providers. [Download a release](https://github.com/LimpingNinja/paradev-windows/releases?q=windows-qol) or use the guides below to add a provider to your own build.

## Independent features

The [upstream base](https://github.com/ParadevAI/Paradev/commit/f5e44cd2d14c7d852bbf9f54dad7f53a617dc661) is common to Windows and the [shared chat core](https://github.com/LimpingNinja/paradev-windows/commit/4aa94fbc7aecfb86a39163573757cf9db59138d0). Each chat branch includes that core. You can merge either one first. The core handles registration, plugin tools, model discovery and reusable usage views.

### Devin Code Native Chat Implementation

Start Devin through ACP, select a Fusion lead and sidekick, and track daily and weekly quotas.

- [Devin guide and screenshots](QoL-Features/DevinCode/README.md)
- [feat/devin-chat](https://github.com/LimpingNinja/paradev-windows/tree/feat/devin-chat) · [Exact implementation](https://github.com/LimpingNinja/paradev-windows/commit/999e342e24917b9ee31a8383295a173700f50f00) · [Provider changes only](https://github.com/LimpingNinja/paradev-windows/compare/4aa94fbc7aecfb86a39163573757cf9db59138d0...999e342e24917b9ee31a8383295a173700f50f00)

### Muse Code Native Chat Implementation

Use Muse beside your editor, approve commands, follow native subagents, and check current and weekly usage.

- [Muse Code guide and screenshots](QoL-Features/MuseCode/README.md)
- [feat/muse-chat](https://github.com/LimpingNinja/paradev-windows/tree/feat/muse-chat) · [Exact implementation](https://github.com/LimpingNinja/paradev-windows/commit/f78ee0f17b452355364beeb1ff0f3d4ce1c758f3) · [Provider changes only](https://github.com/LimpingNinja/paradev-windows/compare/4aa94fbc7aecfb86a39163573757cf9db59138d0...f78ee0f17b452355364beeb1ff0f3d4ce1c758f3)

## Earlier Windows-based builds

The original [Muse](https://github.com/LimpingNinja/paradev-windows/commit/42db77fdb32bd2ed43da55960018b09062662d9a) and [Devin](https://github.com/LimpingNinja/paradev-windows/commit/a02fac65e3267e2a6e16e6d122d1fd9742e43ab8) implementations shipped on [Windows QoL 2.0.16](https://github.com/LimpingNinja/paradev-windows/tree/94d7dadbbe40129e49f13b1f761e36c3369ad225). The original tips are preserved under `archive/pre-split/`. Use the independent branches above for new integrations.
