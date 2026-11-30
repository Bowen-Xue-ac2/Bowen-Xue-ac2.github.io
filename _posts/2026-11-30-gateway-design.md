---
layout: post
title: "Gateway Design: Letting an Agent Live Inside Chrome"
date: 2026-11-30
categories: [engineering, architecture]
---

I wanted an agent to be my bookmark butler. Not a browser extension with a settings page — an actual agent, running on its own machine, that keeps my bookmarks organized while I do other things. The bookmarks live in my Chrome on Windows. The agent, oag, runs on a separate Linux VM. So the whole problem was the gap between the two machines, and the answer was a gateway: a Chrome that the agent owns, speaking the same protocol DevTools uses.

## Two halves, one job

The design split into two halves with a clean boundary. On the agent's VM, a gateway Chrome that organizes. In my Chrome, a small extension that applies. The gateway does the thinking; the extension does the filing. Nothing else crosses the boundary except files: I export my bookmarks, the gateway organizes them, the extension files the result.

That split was deliberate. The extension runs inside my real browser, so it can move bookmarks around — but it can't create them, and it has no opinions about structure. The gateway runs on the agent's machine, so it can run real scripts and keep the organized tree as a file — but it never sees my live browser. Exports are the transport between the two.

## The gateway

The gateway is deliberately boring: stock Chrome, headless, with remote debugging on `localhost:9222` and a persistent profile. A relaunch script brings it back after a VM restart:

```bash
exec google-chrome --headless=new --no-sandbox --disable-gpu \
  --disable-dev-shm-usage --remote-debugging-port=9222 \
  --user-data-dir=/home/hatch/workspace/chrome-butler-profile \
  --no-first-run --disable-extensions \
  --window-size=1280,900 about:blank
```

Port 9222 is the whole interface. Over the Chrome DevTools Protocol, scripts can list tabs, read the bookmark tree, and apply edits — the same protocol DevTools itself uses. A small `test-cdp.js` proves the connection works before anything else runs. Nothing custom, nothing clever: the gateway is a browser with a door left open on localhost, and only localhost.

## The organizer

The organizing itself is a set of small Node scripts in `~/workspace/chrome-butler/`. `organize.js` builds the tree from an export. `apply-edits.js` turns a planned tree into concrete moves. `add-community.js`, `add-finance.js`, and `subfolder-ai.js` handle the fiddly bits — new sections, and the rule that AI tools split into one subfolder per company instead of one big pile. The source of truth is `organized-tree.json`, a plain file I can read, diff, and fix by hand.

The result: 58 bookmarks in 8 folders — AI tools split per company, Dev & Git, Study, Finance & Data, Math tools, Interesting, Community, and a Chinese reading folder — with `chrome://dino/` left loose on the bar, exactly where I wanted it.

## The extension

The extension in my Chrome is the live filer. Version 1.2.0, and it earned the version bump: versions 1.0 and 1.1 used `tree[0]` as the bookmarks bar, which meant Apply and auto-filing could never have worked. The fix was one of those bugs that is embarrassing in hindsight and invisible until you actually test the path. The extension now files bookmarks into the folders the gateway designed.

## What didn't work

Two things, and they're the honest part of this post.

First, live sync never happened. I signed into Google in the agent's cloud browser, but that ran in a separate environment — its profile was never the gateway's profile, so nothing synced into the gateway. The gateway still works only from exports. The organizing is real; the "live" in "live sync" is not.

Second, the extension can't create bookmarks. So the 17 new ones the gateway found — Community, Finance & Data additions, Claude, Grok, Gemini — exist only in the cloud copy until I import them and let the extension file them. A gateway that can organize but not deliver is half a system, and that half is still manual.

And as of writing, the gateway Chrome itself needs reinstalling on the VM — no Chrome binary at the usual paths. The design survived; the installation didn't.

## Was it worth it?

Yes, with the scope understood. The gateway does what it was built for: the organizing lives on the agent's machine, the tree is a file, and the rules are scripts instead of vibes. What's open is the last mile — live sync into the gateway, and delivery of new bookmarks without a manual import. That's the next post, once it's actually built.
