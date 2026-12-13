# Paradev Windows QoL history

[Windows QoL](https://github.com/LimpingNinja/paradev-windows/tree/Paradev-windows-QoL) includes the [Windows port](https://github.com/LimpingNinja/paradev-windows/tree/feat/windows) plus the optional patches in the static [patch inventory](QoL-Features/patches.md).

On this branch, Muse and Devin are downloadable provider packs, not compiled into the app. QoL releases ship each pack as a separate `.pack.json` asset and `provider-author-kit.zip` for authors. Import a pack in **Settings → Agents → Chat Agent Marketplace → Import provider package**, review its publisher, digest and requested access, and approve only packs you trust. Feature implementation: [`feat/provider-platform` at `6f7c703d3a5f4a209593c5b65403cc3a54646d73`](https://github.com/LimpingNinja/paradev-windows/commit/6f7c703d3a5f4a209593c5b65403cc3a54646d73). Earlier QoL releases compiled these providers into the app. [Download a release](https://github.com/LimpingNinja/paradev-windows/releases?q=windows-qol) or use the guides below.

## Independent features

The [upstream base](https://github.com/ParadevAI/Paradev/commit/f5e44cd2d14c7d852bbf9f54dad7f53a617dc661) is common to Windows and the [shared chat core](https://github.com/LimpingNinja/paradev-windows/commit/660786f5d65598071011a1f90ebc7ad6055933df). Each chat branch includes that core. You can merge either one first. The core handles registration, plugin tools, model discovery and reusable usage views.

### Devin Code Native Chat Implementation

Start Devin through ACP, select a Fusion lead and sidekick, and track daily and weekly quotas. On QoL releases, Devin ships as the `devin-<version>.pack.json` asset; import it as described above, then install and sign in to the Devin CLI.

- [Devin guide and screenshots](QoL-Features/DevinCode/README.md)
- [feat/devin-chat](https://github.com/LimpingNinja/paradev-windows/tree/feat/devin-chat) · [Exact implementation](https://github.com/LimpingNinja/paradev-windows/commit/908122aed4d36637f170c391561b65e8c464c0b2) · [Provider changes only](https://github.com/LimpingNinja/paradev-windows/compare/660786f5d65598071011a1f90ebc7ad6055933df...908122aed4d36637f170c391561b65e8c464c0b2)

### Muse Code Native Chat Implementation

Use Muse beside your editor, approve commands, follow native subagents, and check current and weekly usage. On QoL releases, Muse ships as the `muse-<version>.pack.json` asset; import it as described above, then install Muse and sign in.

- [Muse Code guide and screenshots](QoL-Features/MuseCode/README.md)
- [feat/muse-chat](https://github.com/LimpingNinja/paradev-windows/tree/feat/muse-chat) · [Exact implementation](https://github.com/LimpingNinja/paradev-windows/commit/102cc29a8bb5549aafefde6e71188eff846b38c2) · [Provider changes only](https://github.com/LimpingNinja/paradev-windows/compare/660786f5d65598071011a1f90ebc7ad6055933df...102cc29a8bb5549aafefde6e71188eff846b38c2)

## Earlier Windows-based builds

The original [Muse](https://github.com/LimpingNinja/paradev-windows/commit/42db77fdb32bd2ed43da55960018b09062662d9a) and [Devin](https://github.com/LimpingNinja/paradev-windows/commit/a02fac65e3267e2a6e16e6d122d1fd9742e43ab8) implementations shipped on [Windows QoL 2.0.16](https://github.com/LimpingNinja/paradev-windows/tree/94d7dadbbe40129e49f13b1f761e36c3369ad225). The original tips are preserved under `archive/pre-split/`, and the independent compiled branches above are preserved under their headings. For a new integration, import a QoL pack or build your own with `provider-author-kit.zip`.
