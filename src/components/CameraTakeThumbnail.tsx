import { useMemo } from 'react';
import { assetUrl } from '../core/api';
import { previewCameraTake, type CameraTake } from '../core/cameraTakes';
import type { Project } from '../core/project';
import { projectPreview } from '../core/projectPreview';
import { workflowSceneSnapshot } from '../core/workflowSession';
import ProjectPreviewImage from './ProjectPreviewImage';

/** Reuse the shared, bounded preview renderer until a rendered first frame is saved. */
type Props = { take: CameraTake; project: Project; signature: string };
export default function CameraTakeThumbnail(props: Props) {
  return props.take.thumbnailAssetId ? <img src={assetUrl(props.take.thumbnailAssetId)} alt={`${props.take.name} thumbnail`} /> : <TakePreview {...props} />;
}
function TakePreview({ take, project, signature }: Props) {
  const summary = useMemo(() => ({ id: take.id, name: take.name, updatedAt: signature, duration: take.duration, objectCount: project.objects.length, hasMotion: true,
    preview: projectPreview(previewCameraTake({ ...workflowSceneSnapshot(project), cameraTakes: [take] }, take.id)) }), [take.id, take.name, signature]);
  return <ProjectPreviewImage project={summary} />;
}
