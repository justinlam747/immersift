export type GuideEncodingRequest =
  | { id: number; command: 'start'; width: number; height: number; fps: number }
  | { id: number; command: 'frame'; frame: VideoFrame }
  | { id: number; command: 'finish' };

export type GuideEncodingReply = { id: number; available?: boolean; buffer?: ArrayBuffer; mimeType?: string; error?: string };
