# Scene Knowledge

Open **Scene Knowledge** from the editor's workflow button, or use `#knowledge`. Switch back with **Scene Editor**. Both workspaces edit the same project; camera keys, scene objects and the playhead stay intact.

Add photos or a video, then assign each reference a purpose:

- **Composition view:** an image of the physical scene. Enabled composition images condition World Labs, with the composition anchor first. Use views of the same space.
- **Product identity:** a closeup used by Director's semantic analysis to describe visible product features.
- **Style reference:** an appearance reference used by semantic analysis, rather than another view of the physical scene.

Videos accept MP4, MOV or WebM under 50 MB and up to 60 seconds. The server normalizes playback and extracts three sampled frames. The node displays the video and timestamps; select which stills to include. World Labs receives selected composition frames, rather than the original video. Up to eight distinct conditioning images can be submitted.

**Analyze references** uses Gemini to identify visible products, materials, placement and composition. Each detail lists its supporting references and distinguishes observed, inferred and uncertain information. Correct details directly and lock the ones to preserve. Reanalysis retains locked user corrections. Inferred facts and prompts are guidance, not proof of exact reconstruction or product fidelity.

Describe the desired scene and adjust theme, lighting and palette. Product identity and composition preservation start enabled. **World Labs request** shows the compiled prompt, ordered conditioning images, model, price estimate and provider payload. Editing the final prompt creates an explicit override; **Use compiled prompt** returns to the connected inputs. Product/style references affect world generation through analyzed text; their pixels are not submitted as scene views.

**Generate scene** saves a request snapshot before submission. Later graph edits belong to the next generation. **Saved generation inputs** records the actual prompt and images used for the result. Job IDs survive reload; checking progress polls the saved operation. If no submission marker exists on the server, recovery resumes the saved request using the same idempotent job ID. Existing submission markers are never submitted again. A completed world is applied to the same project and can be explored and recorded with the existing editor and phone camera controls. Undo retains the generated result and exposes an explicit action to apply it again.

References, facts, direction, node positions and the latest world request are saved in the project. Edits also recover from the browser draft; **Save project** stores them on the local server. Existing worlds are initialized from their original provenance. Director is available in either workspace and receives enabled graph references and preservation constraints. While Director generates a world, its actual prompt, ordered images and provider payload appear separately from the editable next-generation draft.

Gemini analysis requires `GEMINI_API_KEY`; world generation requires `WORLDLABS_API_KEY`. Opening the page or moving nodes starts no generation. The first version has one active scene and its latest world run; multiple takes and camera filters are outside this workspace.
