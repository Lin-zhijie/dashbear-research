import React, { useMemo } from "react";
import { imageLoader, MarkdownReader, type prepareMarkdown } from "@dashbear/document-kit";
import { buildPluginAssetUrlBase } from "../plugin-bridge-protocol.js";

// Stream only requested images. The main process validates the physical target.
export function topicImageUrl(topicId: string, path: string) {
  return buildPluginAssetUrlBase("workspace", topicId)
    + path.split("/").map(encodeURIComponent).join("/") + "?workspace-image=1";
}

export function useTopicImages(topicId: string, revision = 0) {
  return useMemo(() => imageLoader(path => topicImageUrl(topicId, path)), [topicId, revision]);
}

type TopicMarkdownProps = {
  path: string;
  topicId: string;
  workspaceRoot: string;
  visible: boolean;
  follow?: React.MouseEventHandler;
} & ({ text: string; prepared?: never } | { text?: never; prepared: ReturnType<typeof prepareMarkdown> });

export function TopicMarkdown({ path, topicId, workspaceRoot, text, prepared, visible, follow }: TopicMarkdownProps) {
  const loadImage = useTopicImages(topicId);
  if (prepared) {
    return <MarkdownReader workspaceRoot={workspaceRoot} path={path} prepared={prepared} visible={visible} loadImage={loadImage} onClick={follow} />;
  }
  return <MarkdownReader workspaceRoot={workspaceRoot} path={path} text={text ?? ""} visible={visible} loadImage={loadImage} onClick={follow} />;
}
