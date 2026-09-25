# Generated 3D objects

Open **Objects → Generate object**. Choose **Upload image** or **Describe object** from **Start with**. Upload one PNG, JPEG or WebP, or describe the object to generate a concept with Gemini. Review the image, then choose **Generate 3D**. Conversion never starts automatically after concept generation.

The image must be under 30 MB, at least 64 pixels on each side, and at most 4,194,304 pixels total. Use an isolated, fully visible object. The uploaded or generated image is retained alongside the result.

Orbit the textured preview at the top of the sidebar, choose a name and height, then **Add to scene**. Height defaults to one meter and preserves proportions; all dimensions must remain within the editor's 0.05–20 meter limits. Placement uses the floor marker when present, otherwise the normal box insertion position. Adding is undoable. The prop supports existing move, rotate, scale, whole-object animation and **Save object** controls. Generated meshes are static; they do not contain an editable skeleton or procedural parts.

Recent generations belong to the saved project and survive closing the panel or reloading. **Regenerate 3D** makes a new request using the same image. If a submission response is lost, **Recover request** uses the saved request ID. Restarted or timed-out provider work is never resubmitted automatically: an explicit new attempt may incur a new provider charge.

## Editing scene objects

Choose **Scene objects** from the sidebar section dropdown, then select an object under **In this scene**. Edit its name and dimensions directly, or choose **Edit transforms** to open its scene controls. The trash icon removes the selected object and its motion; Undo restores both. **Save to library** adds a reusable copy under **Saved objects**. Switching between generation sections keeps unfinished prompts while the sidebar remains open.

## Configuration

Set `STABILITY_API_KEY` in the server environment. Text concepts use the existing `GEMINI_API_KEY` and `GEMINI_IMAGE_MODEL`. Keys never enter the browser. The hosted request uses `POST https://api.stability.ai/v2beta/3d/stable-fast-3d` with multipart `image` and leaves tuning parameters at provider defaults. See the [official API specification](https://api.stability.ai/v2alpha/openapi).

Results are stored as self-contained GLB 2 assets up to 50 MB. Models and textures must finish loading before thumbnails, Director captures or video guides can render. Missing models show an editor error and block capture.

## API

- `GET /api/capabilities` includes `stableFast3d`.
- `POST /api/object-jobs` accepts `id`, `projectId`, `name`, and one stage: `concept` with `prompt`; `image` with `sourceAssetId` to retain an upload; or `mesh` with `sourceAssetId` to convert an approved image. The project must already be saved. It returns HTTP 202 with the durable job.
- `GET /api/object-jobs/:id` reads a job. `GET /api/object-jobs?projectId=...` lists a project's jobs newest first.
- Jobs have `running`, `completed` or `failed` status, timestamps, source/model asset IDs when available, and structured error codes. Reusing an ID with identical input returns the original job; changed input returns HTTP 409. Explicit retries use new IDs.
- Scene objects and saved-object specifications accept optional `modelAssetId`. Model assets use role `model` and MIME type `model/gltf-binary`. Models are permitted only on `box` props and cannot coexist with `geometry`. Existing project version 2 files remain compatible.
- Director does not generate meshes in this version. It can continue manipulating generated props using ordinary transforms.

Tests use deterministic local image/GLB fixtures and mocked providers; they do not spend API credits. Run `npm test`, `npm run build`, and `npm run test:browser -- tests/browser/object-generation.spec.ts`.
