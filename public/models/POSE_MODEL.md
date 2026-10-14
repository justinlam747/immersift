# Desktop body and forearm detector

`pose_landmarker_lite.task` is Google's MediaPipe Pose Landmarker Lite model, float16, version 1. It is separate from the CC0 humanoid assets in this directory.

- Source: https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task
- SHA-256: `59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a`
- Model and usage documentation: https://ai.google.dev/edge/mediapipe/solutions/vision/pose_landmarker
- MediaPipe project license: https://github.com/google-ai-edge/mediapipe/blob/master/LICENSE

The desktop loads this model and the pinned `@mediapipe/tasks-vision` runtime locally. Phone images are processed in a browser worker and are not uploaded to the model provider. The reach sidebar uses confident elbow/wrist observations for its overlay. **Phone mapping → Full-body posing** uses the model's image and hip-centered world landmarks to map visible body joints onto the selected humanoid, with pose saving and timeline recording. It keeps scene placement anchored and preserves authored joints when their landmarks are not visible. This is approximate camera-based posing, not measured room translation or finger capture.
