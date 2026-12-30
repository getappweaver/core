# AI configuration features

## Choose the AI skills available in your workspace {#core.ai-skills}
- Status: stable
- Tags: ai, skills, workspace
- Surfaces: web, dm
- Media:
  - poster: landing/assets/skills-manager.png

Enable or disable managed skills per workspace and customize the working
instructions the agent receives. The web Skills tab shows enabled and disabled
skills in one place.

Implementation: [skills commands](definition.ts) and [workspace settings](handler.ts).

## Turn a workflow into a reusable skill {#core.ai-skill-authoring}
- Status: stable
- Tags: ai, skills, power-user
- Surfaces: web, dm

In Skills Manager, use **Open in Timeline** to open the `SKILL.md` editor.
Write or paste a skill and save it directly, or use **Draft with AI** with
optional chat context and a model source and model of your choice. Drafting
can be canceled or retried without blocking the editor. Review an AI suggestion
before applying it, then click **Save** to persist the skill.

From Nostr DM, use `/skills learn` to create or refine a skill with AI.

Implementation: [skill authoring](definition.ts) and [save and review flow](handler.ts).
