# Paradev Windows QoL history

[Windows QoL](https://github.com/LimpingNinja/paradev-windows/tree/Paradev-windows-QoL) includes the [Windows port](https://github.com/LimpingNinja/paradev-windows/tree/feat/windows) and both chat providers. [Download a release](https://github.com/LimpingNinja/paradev-windows/releases?q=windows-qol) or use the guides below to add a provider to your own build.

## Independent features

The [upstream base](https://github.com/ParadevAI/Paradev/commit/f5e44cd2d14c7d852bbf9f54dad7f53a617dc661) is common to Windows and the [shared chat core](https://github.com/LimpingNinja/paradev-windows/commit/660786f5d65598071011a1f90ebc7ad6055933df). Each chat branch includes that core. You can merge either one first. The core handles registration, plugin tools, model discovery and reusable usage views.

### Devin Code Native Chat Implementation

Start Devin through ACP, select a Fusion lead and sidekick, and track daily and weekly quotas.

- [Devin guide and screenshots](QoL-Features/DevinCode/README.md)
- [feat/devin-chat](https://github.com/LimpingNinja/paradev-windows/tree/feat/devin-chat) · [Exact implementation](https://github.com/LimpingNinja/paradev-windows/commit/908122aed4d36637f170c391561b65e8c464c0b2) · [Provider changes only](https://github.com/LimpingNinja/paradev-windows/compare/660786f5d65598071011a1f90ebc7ad6055933df...908122aed4d36637f170c391561b65e8c464c0b2)

### Muse Code Native Chat Implementation

Use Muse beside your editor, approve commands, follow native subagents, and check current and weekly usage.

- [Muse Code guide and screenshots](QoL-Features/MuseCode/README.md)
- [feat/muse-chat](https://github.com/LimpingNinja/paradev-windows/tree/feat/muse-chat) · [Exact implementation](https://github.com/LimpingNinja/paradev-windows/commit/102cc29a8bb5549aafefde6e71188eff846b38c2) · [Provider changes only](https://github.com/LimpingNinja/paradev-windows/compare/660786f5d65598071011a1f90ebc7ad6055933df...102cc29a8bb5549aafefde6e71188eff846b38c2)

## Earlier Windows-based builds

The original [Muse](https://github.com/LimpingNinja/paradev-windows/commit/42db77fdb32bd2ed43da55960018b09062662d9a) and [Devin](https://github.com/LimpingNinja/paradev-windows/commit/a02fac65e3267e2a6e16e6d122d1fd9742e43ab8) implementations shipped on [Windows QoL 2.0.16](https://github.com/LimpingNinja/paradev-windows/tree/94d7dadbbe40129e49f13b1f761e36c3369ad225). The original tips are preserved under `archive/pre-split/`. Use the independent branches above for new integrations.
