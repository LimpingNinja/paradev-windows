# Muse Code in Paradev chat

Choose **Muse Code** in the model picker to work with Muse in the same window as your editor. Ask it to explain a project, open one of the files it mentions, and follow up without leaving the conversation.

![Muse explaining a repository beside its package.json file in the editor](screenshots/chat-and-editor.png)

## Start a conversation

1. Install Muse Code **1.4.28 or later** on the machine that runs the workspace. Run `muse --version` there and sign in with `muse login`.
2. Download the `muse-<version>.pack.json` asset from the QoL release and open **Settings → Agents → Chat Agent Marketplace → Import provider package**. Review the publisher, digest and requested access, and approve only a pack you trust: its worker runs with your operating system account’s permissions. Then stage and install it.
3. In Paradev Settings, turn on **Open agents in chat**. You can still use the terminal for individual sessions.
4. Open **Settings → Agents → Muse Code**. Check the default model and the reasoning levels available for each model. A saved configuration can use its own label and environment.
5. Open **New Workspace**, pick a project, and choose **Muse Code** in the model picker. Try asking “Which files handle a new workspace, and how do they fit together?”

![The Agents panel with Muse usage, the default model, and reasoning levels for Wonder, Ember, and Spark](screenshots/agents-and-models.png)

Your account determines which models you can use. The picker asks Muse for the current list. If the first response is empty, Paradev checks the CLI directly and can show bundled choices until discovery succeeds. Reopen the picker to check again. A bundled choice does not grant access to a model.

## Review actions and guide the work

The chat shows streaming replies, file activity, commands, and tool results. When Muse asks to run a command, you can inspect it and choose **Allow once** or **Reject**. You can also answer questions and review multi-step requests in the conversation.

![Muse asking for permission to run a PowerShell command, with Reject and Allow once buttons](screenshots/command-approval.png)

New chats start in **Default** mode. The other choices are **Ask for approval**, **Deny unless allowed**, and **Full access**. Choose the mode you want for the work at hand.

- Attach an image or file, invoke a Muse skill from the slash menu, or use `/compact` to condense the conversation.
- Send a correction while Muse is working, interrupt a reply, or resume a previous conversation in the same workspace. Fork a whole session to try another approach.
- Ask Muse to delegate a task. Chat tracks native subagents and their results, including work that finishes after the parent’s first reply. You can send instructions to a running child or stop it.

## Check usage

The chat tracks tokens and context use. **Settings → Agents → Muse Code** and **Settings → Usage** show subscription windows and reset times reported by the signed-in Muse CLI. Paradev reads one Muse login. Manage that login in the CLI.

Turn on **Show quota rings on sidebar** in Usage settings. Hover over the Muse ring to see the current and weekly windows, or click it to open Usage. The ring appears when Muse reports quota data.

![Muse sidebar ring showing the current window, weekly usage, and reset times](screenshots/sidebar-usage.png)

## Build Muse Code in instead (compiled route)

The branch below compiles Muse into Paradev. For the downloadable pack, use the import step above. To make your own provider, start from `provider-author-kit.zip`.

[feat/muse-chat](https://github.com/LimpingNinja/paradev-windows/tree/feat/muse-chat) · [Exact implementation](https://github.com/LimpingNinja/paradev-windows/commit/102cc29a8bb5549aafefde6e71188eff846b38c2) · [Provider changes only](https://github.com/LimpingNinja/paradev-windows/compare/660786f5d65598071011a1f90ebc7ad6055933df...102cc29a8bb5549aafefde6e71188eff846b38c2)

Start from a clean topic branch at the [upstream snapshot](https://github.com/ParadevAI/Paradev/commit/f5e44cd2d14c7d852bbf9f54dad7f53a617dc661). Merge the feature branch to include its shared chat core. Windows and Devin are optional.

```sh
git fetch https://github.com/LimpingNinja/paradev-windows.git refs/heads/feat/muse-chat
git merge --no-ff FETCH_HEAD
```

Build the desktop and host service together. To include Windows, repeat the merge with `feat/windows` and use the [Windows build instructions](../../apps/desktop/BUILDING.md#windows-x64-local-build).

The packaged [Muse provider](../../providers/muse/README.md) runs `muse serve` over MSP in its own worker. It shares the [JSON-RPC transport](../../packages/chat-runtime/src/harness/stdioRpc) and [managed plugin support](../../docs/plugins.md#muse-and-devin-chat) with other chat providers.

[Back to QoL history](../../QoL-History.md)
