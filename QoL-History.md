# Paradev Windows QoL history

[Windows QoL](https://github.com/LimpingNinja/paradev-windows/tree/Paradev-windows-QoL) includes the [Windows port](https://github.com/LimpingNinja/paradev-windows/tree/feat/windows) plus the optional patches in the static [patch inventory](QoL-Features/patches.md).

On this branch, Muse and Devin are downloadable provider packs, not compiled into the app. QoL releases ship each pack as a separate `.pack.json` asset and `provider-author-kit.zip` for authors. Import a pack in **Settings → Agents → Chat Agent Marketplace → Import provider package**, review its publisher, digest and requested access, and approve only packs you trust. Earlier QoL releases compiled these providers into the app. [Download a release](https://github.com/LimpingNinja/paradev-windows/releases?q=windows-qol) or use the guides below.

## Independent features

The [provider platform](https://github.com/LimpingNinja/paradev-windows/tree/feat/provider-platform) combines Windows and the original shared chat core. The [subagent panel](https://github.com/LimpingNinja/paradev-windows/tree/feat/subagent-panel), [delegation tools](https://github.com/LimpingNinja/paradev-windows/tree/feat/agent-tooling) and the two provider branches below each build directly on that platform. [Compare the active branches](https://github.com/LimpingNinja/paradev-windows/tree/main#choose-individual-features).

### Devin Code provider

Start Devin through ACP, select a Fusion lead and sidekick, and track daily and weekly quotas. On QoL releases, Devin ships as the `devin-<version>.pack.json` asset; import it as described above, then install and sign in to the Devin CLI.

- [Devin guide and screenshots](QoL-Features/DevinCode/README.md)
- [Provider source](https://github.com/LimpingNinja/paradev-windows/tree/feat/devin-provider/providers/devin) · [Changes since the platform](https://github.com/LimpingNinja/paradev-windows/compare/feat/provider-platform...feat/devin-provider)

### Muse Code provider

Use Muse beside your editor, approve commands, follow native subagents, and check current and weekly usage. On QoL releases, Muse ships as the `muse-<version>.pack.json` asset; import it as described above, then install Muse and sign in.

- [Muse Code guide and screenshots](QoL-Features/MuseCode/README.md)
- [Provider source](https://github.com/LimpingNinja/paradev-windows/tree/feat/muse-provider/providers/muse) · [Changes since the platform](https://github.com/LimpingNinja/paradev-windows/compare/feat/provider-platform...feat/muse-provider)

## Earlier Windows-based builds

The original [Muse](https://github.com/LimpingNinja/paradev-windows/commit/42db77fdb32bd2ed43da55960018b09062662d9a) and [Devin](https://github.com/LimpingNinja/paradev-windows/commit/a02fac65e3267e2a6e16e6d122d1fd9742e43ab8) implementations shipped on [Windows QoL 2.0.16](https://github.com/LimpingNinja/paradev-windows/tree/94d7dadbbe40129e49f13b1f761e36c3369ad225). These builds included the chat integrations in the app. For a new integration, import a QoL pack or build your own with `provider-author-kit.zip`.
