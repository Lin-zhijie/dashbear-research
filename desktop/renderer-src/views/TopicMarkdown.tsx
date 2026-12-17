import React, { useMemo } from "react";
import { imageLoader, MarkdownReader } from "@dashbear/document-kit";
import { buildPluginAssetUrlBase } from "../plugin-bridge-protocol.js";

// Stream only requested images. The main process validates the physical target.
export function topicImageUrl(topicId: string, path: string) {
  return buildPluginAssetUrlBase("workspace", topicId)
    + path.split("/").map(encodeURIComponent).join("/") + "?workspace-image=1";
}

export function useTopicImages(topicId: string, revision = 0) {
  return useMemo(() => imageLoader(path => topicImageUrl(topicId, path)), [topicId, revision]);
}

export function TopicMarkdown({ path, topicId, workspaceRoot, text, visible, follow }: {
  path: string; topicId: string; workspaceRoot: string; text: string; visible: boolean; follow?: React.MouseEventHandler;
}) {
  const loadImage = useTopicImages(topicId);
  return <MarkdownReader workspaceRoot={workspaceRoot} path={path} text={text} visible={visible} loadImage={loadImage} onClick={follow} />;
}
