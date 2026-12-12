# Muse Code in Paradev chat

Choose **Muse Code** in the model picker to work with Muse in the same window as your editor. Ask it to explain a project, open one of the files it mentions, and follow up without leaving the conversation.

![Muse explaining a repository beside its package.json file in the editor](screenshots/chat-and-editor.png)

## Start a conversation

1. Install Muse Code **1.4.28 or later** on the machine that runs the workspace. Run `muse --version` there and sign in with `muse login`.
2. In Paradev Settings, turn on **Open agents in chat**. You can still use the terminal for individual sessions.
3. Open **Settings → Agents → Muse Code**. Check the default model and the reasoning levels available for each model. A saved configuration can use its own label and environment.
4. Open **New Workspace**, pick a project, and choose **Muse Code** in the model picker. Try asking “Which files handle a new workspace, and how do they fit together?”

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

## Add just Muse to your own build

The [standalone branch](https://github.com/LimpingNinja/paradev-windows/tree/feat/muse-chat) contains the implementation. The [original commit](https://github.com/LimpingNinja/paradev-windows/commit/42db77fdb32bd2ed43da55960018b09062662d9a) is based on [Windows main at `3003fd059e`](https://github.com/LimpingNinja/paradev-windows/commit/3003fd059eaa0415c00960a4eaf687171aada6e4). From a clean feature branch in a compatible checkout, run

```sh
git fetch https://github.com/LimpingNinja/paradev-windows.git refs/heads/feat/muse-chat
git cherry-pick 42db77fdb32bd2ed43da55960018b09062662d9a
```

Build the desktop and host service from the same revision. See the [Windows build instructions](https://github.com/LimpingNinja/paradev-windows/blob/42db77fdb32bd2ed43da55960018b09062662d9a/apps/desktop/BUILDING.md). Other Paradev revisions may need adjustments to the chat registry, model catalog, or desktop settings.

Paradev runs `muse serve` over the Muse Session Protocol. The [Muse adapter](https://github.com/LimpingNinja/paradev-windows/tree/42db77fdb32bd2ed43da55960018b09062662d9a/packages/chat-runtime/src/harness/muse) handles Muse events. The [shared JSON-RPC transport](https://github.com/LimpingNinja/paradev-windows/tree/42db77fdb32bd2ed43da55960018b09062662d9a/packages/chat-runtime/src/harness/stdioRpc) and [host registration](https://github.com/LimpingNinja/paradev-windows/blob/42db77fdb32bd2ed43da55960018b09062662d9a/packages/host-service/src/chat-v3/nativeHarnesses.ts) can support additional providers.

[Back to QoL history](../../QoL-History.md)
