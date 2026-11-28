# master-bar

A Claude Code mod that adds one bar above your prompt box.

- **Usage rings.** `ctx` shows how full your context window is. `5h` and `7d` show how much of your 5-hour and 7-day usage limits you have used, with the time until each resets. Rings go green, then amber at 50%, then red at 80%. The 5h and 7d rings fill in when you are signed in with a Claude subscription. Sessions on an API key have no such limits and show `–`.
- **Prompt cache timer.** Shows `warm` with the minutes left, or `cold`. The timer restarts whenever a main-thread request reads or writes the prompt cache, and lasts 5 minutes or 1 hour depending on what that request wrote. Subagent requests use a cache of their own and don't count.
- **Master prompt button** (hotkey `m`). Rewrites the draft in your prompt box into a clearer, more complete request and puts it back in the box for you to read before you send. **Undo** (hotkey `u`) brings your draft back. You can also type `/master-prompt <draft>`.

The bar itself makes no model calls. Only Master prompt does: it sends your draft, the current folder's name and the last few messages of the conversation to the model you choose (below).

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install master-bar --marketplace DragonX22/claude-master-bar
```

Answer `y` to add the marketplace, then pick the user scope so the bar loads in every session.

From a shell:

```
claude plugin install master-bar --marketplace DragonX22/claude-master-bar
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `DragonX22/claude-master-bar`, then Add plugin.

## Settings

`model`: the model Master prompt uses to rewrite your draft: `opus` (the default), `sonnet` or `haiku`. To change it, run `/plugin configure master-bar@claude-master-bar`.

## Turn it off

Run `/plugin`, or `claude plugin disable master-bar@claude-master-bar`.

## License

MIT. See [LICENSE](LICENSE).
