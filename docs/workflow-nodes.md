# Workflow nodes

Choose **Workflows** from a viewport's view selector. It fills that pane and also works beside another view. The header workflow icon switches the first pane. Drag node headings to arrange the canvas, draw wires between compatible handles, and double-click a wire to disconnect it.

Right-click an empty area of the workflow canvas to add a node at that position. Keyboard users can focus the canvas and press Shift+F10. The menu also contains recording controls and expandable Workflow tools. Escape or clicking outside closes it.

**Record take** records the chosen number of seconds from the start of the composition timeline. Stop early to save a shorter take. Each recording preserves an independent snapshot of the complete composition: cameras, humanoid animation and poses, every object's animation and properties, environment and scene settings. Later scene edits do not change a saved take. Phone camera takes also freeze the composition when their recording is saved. Legacy camera recordings retain their original trajectory and use the scene available when imported.

In a **Take**, write a prompt and use **Optimize**, choose Google Gemini or fal FLUX.2 for an optional first-frame image, and use **Prepare reference** to render a downloadable reference video. **Generate video** creates a separate **Generated** node connected to the Take. These are explicit provider requests. Current video providers support up to ten seconds; shorter or fractional takes use a whole-second guide of at least four seconds, holding the ending pose, and the result is trimmed to the recorded duration. The estimate reflects the provider duration. Saved request IDs support recovery after navigation or reload without silently submitting a replacement.

Connect a Generated node's **Next clip / Output** to another Generated node's **Previous clip**. Connect the last node to **Final Output**. For A → B → Final Output, the export contains A followed by B. Final Output lists every clip in the sequence and offers a file name, quality, MP4/WebM format, aspect ratio and frame rate. **Compile & download** exports that ordered sequence, up to sixteen clips and sixty seconds. Downloading completed clips does not submit video generation requests.

An **Object** starts with a black preview, prompt and Optimize action. Generate an image with the selected provider, review it, then **Generate object** through Stable Fast 3D. **Prompt to object** generates a fresh concept from the current prompt and continues directly to the model. The result appears in the orbitable preview and can be downloaded as a GLB.

Gemini requires `GEMINI_API_KEY`, FLUX/video require `FAL_KEY`, and Stable Fast 3D requires `STABILITY_API_KEY` on the server. Optimize uses Gemini. Project saves and portable scene files include take snapshots, generated images/models, clips and retained workflow outputs.
