# Director agent API additions

These local studio routes share project-scoped persistent memory and take records. Existing Director proposal, decision and execution APIs remain the command path for scene changes. State mutations emit persisted bounded audit events with actor, action, outcome and timestamp. Project envelopes expose constraints and next actions.

| Method | Route | Purpose | Status |
| --- | --- | --- | --- |
| GET | `/api/director/projects/:id` | Read memory, conversation and saved takes | AF |
| POST | `/api/director/projects/:id/memories` | Create or correct and lock a memory | AF |
| DELETE | `/api/director/projects/:id/memories/:memoryId` | Forget a memory | AF |
| DELETE | `/api/director/projects/:id/conversation` | Clear durable conversation and summary | AF |
| PATCH | `/api/director/projects/:id/takes/:takeId` | Save rating and feedback | AF |
| POST | `/api/director/projects/:id/takes/:takeId/assessment` | Assess captured views of an applied saved take | AF |

`POST /api/director/turns` additionally accepts optional agent settings and rendered view evidence. It runs bounded tools, returns activity and prompt/assessment results, and stages scene changes through validated proposals. Secrets remain on the server.
