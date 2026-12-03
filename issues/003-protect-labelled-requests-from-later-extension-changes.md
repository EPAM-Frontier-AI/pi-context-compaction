---
id: "003"
title: Protect labelled requests from later extension changes
type: AFK
---

## What to build

Investigate the gap between the selective extension's labelled-context snapshot check and the final provider request. Changes from another Pi extension that run after that check, including later request handlers, are not covered by the current semantic check; the hard guard checks size, not label identity. A changed label could make the model select the wrong event. The existing changelog records this limitation; it is a risk, not a demonstrated production failure.

Prefer a small solution using unmodified Pi, preserving normal coexistence with unrelated extensions. Do not fork Pi or build a proxy or service.

## Acceptance criteria

- [ ] Reproduce a representative late mutation with a deterministic synthetic Pi extension and demonstrate the current outcome without real inference. `proof: runtime`
- [ ] Where Pi's supported hooks permit it, prevent dispatch of an altered labelled request or otherwise preserve the correct event mapping, without breaking legitimate unmodified requests or other strategies. `proof: runtime`
- [ ] Test label/content mutations and normal extension coexistence; document exactly which boundaries are and are not protected.
- [ ] If Pi cannot provide the necessary boundary without a fork, record the concrete limitation and supported alternatives instead of claiming complete protection.

## Blocked by

None — can start immediately.
