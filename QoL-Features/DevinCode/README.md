# Devin Code in Paradev chat

Ask Devin to walk you through a project, then open a file it mentions alongside the conversation. You can follow its tool activity, review a command, or send a correction while it works. Each chat runs its own Devin CLI process through the Agent Client Protocol (ACP).

![Devin chat explaining the integration alongside ModelPanel.tsx in the Paradev editor](screenshots/chat-and-editor.png)

## Start a chat

1. Install the Devin CLI on the machine that runs your workspace. Run `devin --version` and `devin auth login` there.
2. Download the `devin-<version>.pack.json` asset from the QoL release and open **Settings → Agents → Chat Agent Marketplace → Import provider package**. Review the publisher, digest and requested access, and approve only a pack you trust: its worker runs with your operating system account’s permissions. Then stage and install it.
3. In Paradev Settings, turn on **Open agents in chat**. In **Agents → Devin**, check the account, search the models available to you, and see their reasoning levels.
4. Open **New Workspace** or a new chat and choose **Devin** in the model picker. Start with **Ask** if you want to review actions as you go. You can also choose **Code**, **Smart**, **Plan**, or **Bypass Permissions**. The last option lets Devin run tools without waiting for approval.
5. Try asking “Where does this project load its settings? Show me the files before making changes.”

![Devin settings showing daily and weekly limits, a searchable model list, reasoning levels, and permission modes](screenshots/agents-settings.png)

## Choose a Fusion pair

Fusion lets you talk to one Devin session while two models divide the work. The **Lead** plans and reviews the task. The **Sidekick** handles delegated work. Choose either filter first to see compatible partners. Select a pair from the results to use it.

![Fusion picker filtered to a GPT-6.3 Astra lead, with each available sidekick on its own line](screenshots/fusion-picker.png)

For example, select **GPT-6.3 Astra High Thinking + SWE-2.1 Medium**. Changing the effort below the list changes the lead’s effort and keeps the sidekick at Medium. **Speed** appears when the selected model offers it. Both names stay readable when a row wraps.

![The chat composer showing a Fusion pair, its lead effort, and the current permission mode](screenshots/chat-controls.png)

The picker shows pairs that Devin reports for your account. If none appear, check `devin models list` and your plan. [Devin’s Fusion guide](https://docs.devin.ai/cli/fusion) explains eligibility and how each model is metered at its own rate.

## Follow work and usage

- Review streamed replies, commands, file activity, approvals, and the subagent activity Devin reports. You can interrupt a reply and resume saved conversations from workspace history.
- Attach images and files. Paradev links the file when the selected model cannot accept an inline image.
- For quota at a glance, turn on **Settings → Usage → Show quota rings on sidebar**. Hover over the Devin ring for daily and weekly usage and reset times. Click it to open Usage.
- **Agents** and **Usage** read the latest matching status snapshot from the Devin CLI. If it is missing or stale, the meter can be unavailable. Token history comes from the local session database and can still be available.

![Devin sidebar ring and the daily and weekly quota popover](screenshots/sidebar-usage.png)

## Use Paradev plugins

New and resumed Devin and Muse chats pick up enabled [Paradev plugin tools](../../docs/plugins.md#muse-and-devin-chat). A local CLI bridge connects to the Paradev proxy on demand. The chat does not store the plugin credentials.

Muse asks before enabling plugins because workspace trust also loads the project’s rules and skills. Choose **Continue without plugins** to keep chatting without granting trust. Reopen a stopped session after changing your enabled plugins.

## Build Devin in instead (compiled route)

The branch below compiles Devin into Paradev. For the downloadable pack, use the import step above. To make your own provider, start from `provider-author-kit.zip`.

[feat/devin-chat](https://github.com/LimpingNinja/paradev-windows/tree/feat/devin-chat) · [Exact implementation](https://github.com/LimpingNinja/paradev-windows/commit/908122aed4d36637f170c391561b65e8c464c0b2) · [Provider changes only](https://github.com/LimpingNinja/paradev-windows/compare/660786f5d65598071011a1f90ebc7ad6055933df...908122aed4d36637f170c391561b65e8c464c0b2)

Start from a clean topic branch at the [upstream snapshot](https://github.com/ParadevAI/Paradev/commit/f5e44cd2d14c7d852bbf9f54dad7f53a617dc661). Merge the feature branch to include its shared chat core. Windows and Muse are optional.

```sh
git fetch https://github.com/LimpingNinja/paradev-windows.git refs/heads/feat/devin-chat
git merge --no-ff FETCH_HEAD
```

Build the desktop and host service together. To include Windows, repeat the merge with `feat/windows` and use the [Windows build instructions](../../apps/desktop/BUILDING.md#windows-x64-local-build).

See the [ACP adapter](../../packages/chat-runtime/src/harness/acp/acpAdapter.ts), the packaged [Devin provider](../../providers/devin/README.md) and its [model catalog](../../providers/devin/src/models.ts).

[Back to QoL history](../../QoL-History.md)
