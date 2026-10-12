# Director agent

Director uses a bounded Gemini tool loop for typed and spoken scene work. Open Director, then **Options** to select an interaction mode, prompting strategy, project memory and generation quality.

- **Explore** inspects references and scene views, assesses the scene, and drafts prompts without changing the scene or starting World Labs generation. Explicitly requested memories can still be saved.
- **Generate once** generates one requested world, applies it through the existing undoable editor action, assesses three rendered viewpoints, and suggests improvements.
- **Iterate** assesses each result before generating another attempt. It stops at the configured attempt limit (one to three), estimated World Labs cost limit, cancellation, missing improvement evidence or an assessment error. Stop iteration cancels remaining preparation. Navigation and reload stop further automatic attempts.

Generation requires an explicit request, such as “Generate a scene with a warm wooden cafe interior.” Prompt refinement and discussion alone do not authorize generation. A prompt candidate appears under **Director activity**; edit it and use it to compose a new request. Faithful reconstruction preserves reference contents and layout, while creative direction allows the agent to expand the brief. Enabled composition views condition World Labs; product and style references inform appearance. Pure reference-following retains an empty prompt when no visual change was requested. Locked Scene Knowledge facts are preserved in refined requests.

## Memory and saved takes

Project memory stores explicit user preferences and separate model assessment lessons. Inspect, edit, lock or forget memories in Options. Say “Remember that I prefer warm natural lighting” to save a preference. Locked user corrections remain authoritative over generated observations. Disabling **Use project memory** excludes stored preferences, conversation summaries and past take feedback from agent context and stops recording new conversation turns. The current chat and scene still provide context.

Conversation history and a compact deterministic summary survive server restarts. Clear chat clears saved conversation, while preferences and takes remain available. Records are isolated by project, with limits of 32 memories, 100 conversation messages, 30 takes and 100 audit events. Asset bytes are not stored in memory. The local studio's existing origin restrictions apply to these APIs; this is not a multi-user permission system.

Each Director world take stores its actual routed prompt, ordered conditioning asset IDs, model, quality, prompting strategy, estimated cost and generated environment. Saved takes show visual assessments and allow ratings, written feedback and undoable application of previous results. Recent completed take assessments and user feedback are available to the agent when memory is enabled. Estimates use the application's World Labs pricing table and are not billing receipts.

Assessment uses the main rendered view plus nearby left and right views. Scores cite view IDs and visible evidence, include confidence, and are tied to the captured scene signature. Images cannot establish unseen geometry, exact dimensions or collision safety. An edited scene or a new request stops automatic continuation from an older assessment. Assessment never submits another world directly.

## Runtime and configuration

Use server-only `GEMINI_API_KEY` and `WORLDLABS_API_KEY`. The agent uses `GEMINI_DIRECTOR_MODEL`, then `GEMINI_TEXT_MODEL`, then `gemini-2.5-flash`. Voice retains the existing Gemini Live configuration and delegates scene edits, memory, prompt refinement and assessment to the same agent runtime.

The agent exposes `inspect_scene`, `capture_scene_views`, `analyze_references`, `search_memory`, `update_memory`, `refine_world_prompt`, `generate_world`, `get_world_status`, `assess_scene`, `apply_scene_actions` and `finish`. Tool arguments and results are validated. A turn is bounded to six model rounds, twelve calls and 150 seconds. Raw Gemini thought signatures and tool-call IDs are retained between model rounds. Tool failures are structured results the model can use to correct its next action.

Tools stage actions; `Director` validates and prepares them through the existing project execution path. World generation retains server operation IDs and never blindly resubmits an uncertain request. World API results accept either the current `id` or legacy `world_id` field. The browser performs rendering and bounded iteration while the editor is active; it does not run paid iteration unattended after reload.

## Verification

Run `npm test`, `npm run build`, and relevant browser tests with `npm run test:browser`. Provider tests use mocked transport, and browser tests use mocked world generation. Live generation requires configured credentials and API credits; automated verification does not spend them.
