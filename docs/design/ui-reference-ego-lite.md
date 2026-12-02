# UI reference: what ego-lite shows the user

Observed on 2026-10-14 on ego lite 0.5.1.13 (Profile "Personal"), by running demo agent tasks through `ego-browser` while the user clicked through the UI. Screenshots were taken of the Ego Lite window only. The public docs (lite.ego.app/document) describe the Space button, the Space panel and the blue glow, but none of the in-space controls below.

## Space panel

- Opened from a button in the top-right corner of the window. When agents are working, the button shows a badge with the number of running agents.
- Full-window overview in the style of Mission Control. The header reads "N Spaces" with a dropdown.
- One card per space. The card shows a live thumbnail of the space's current tab. Under it are the space name on the left and the profile name ("Personal") on the right.
- The space an agent is working in has a blue glow around its card and a "Running" pill before its name, for example "Running demo: agent working".
- A "+" card creates a new space.
- A hint at the bottom reads "Hold ⌥ and press S repeatedly to quick-switch Spaces."

## Inside a space while the agent works

- A blue glow frames the whole window.
- The tab strip and the omnibox are covered by a dotted overlay, so the user cannot use them by accident.
- A second, agent-owned cursor moves on the page. A speech-bubble label next to it shows the current action, taken from the `label` the agent passes, for example "click custname".
- A floating control bar sits at the bottom centre. It shows a drag handle, a spinner, the task name, the status "Agent is in control", a "Take over" button and a red "Stop" button.

## After the user presses Take over

- The dotted overlay disappears and the tab strip and omnibox work normally. A fainter glow remains.
- The control bar reads "You're in control" and offers "Return to agent" and "Stop".
- The space's ownership becomes `agentDelegatedToUser`.
- The agent's next browser call fails at once with a hard-stop message. The message says the user has taken control, that the agent must not retry or take control back on its own, and that it should wait until the user says to continue and then call `takeOverTaskSpace(spaceId)`. It suggests offering the user "Continue" or "Finish task".

## What Baton should take from this

- A visible "agent is in control" state on the agent's own window, plus a way for the human to take control with one click. The agent must stop at once and must never take control back by itself.
- The agent cursor with an action label is what makes the agent's work legible to a person watching.
- A count of running agents visible without opening anything.
- Baton's take-over has the same meaning (ego-lite's `agentDelegatedToUser` is Baton's control file `user`, and the agent gets the same hard stop). As in ego-lite, only the explicit Take over (⌘T) takes the page; a click or a key on Baton's live page while the agent drives reaches nothing and shows a note pointing at the button. See design.md, "Take over only by the switch".
- Differences by design: Baton runs a separate Chrome instance, so "switching to a space" means bringing that space's window forward when the user asks, never automatically.
