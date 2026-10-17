export const CHARACTER_BONES: Record<string, [string, string]> = {
  hips: ['DEF-hips', 'Hips'], spine: ['DEF-spine.001', 'Spine'], chest: ['DEF-spine.003', 'Spine2'],
  neck: ['DEF-neck', 'Neck'], head: ['DEF-head', 'Head'],
  'arm.L': ['DEF-upper_arm.L', 'LeftArm'], 'forearm.L': ['DEF-forearm.L', 'LeftForeArm'], 'hand.L': ['DEF-hand.L', 'LeftHand'],
  'arm.R': ['DEF-upper_arm.R', 'RightArm'], 'forearm.R': ['DEF-forearm.R', 'RightForeArm'], 'hand.R': ['DEF-hand.R', 'RightHand'],
  'thigh.L': ['DEF-thigh.L', 'LeftUpLeg'], 'shin.L': ['DEF-shin.L', 'LeftLeg'], 'foot.L': ['DEF-foot.L', 'LeftFoot'],
  'thigh.R': ['DEF-thigh.R', 'RightUpLeg'], 'shin.R': ['DEF-shin.R', 'RightLeg'], 'foot.R': ['DEF-foot.R', 'RightFoot'],
};
export const boneName = (name: string) => name.replace(/^mixamorig\d*[:_]?/i, '').replace(/[^a-z0-9]/gi, '').toLowerCase();
export function mapCharacterBones<T>(bones: { name: string; value: T }[]): Map<string, T> {
  const mapped = new Map<string, T>();
  for (const [id, aliases] of Object.entries(CHARACTER_BONES)) {
    const matches = bones.filter(bone => aliases.some(alias => boneName(alias) === boneName(bone.name)));
    if (matches.length !== 1) throw new Error(`Unsupported character skeleton: expected one ${aliases[1]} bone.`);
    mapped.set(id, matches[0].value);
  }
  return mapped;
}
