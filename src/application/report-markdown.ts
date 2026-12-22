// 保持内核和桌面端使用相同的 Markdown 解析与路径语义。构建时只打包这两个纯函数。
export { inspectMarkdown } from "@dashbear/document-kit/markdown";
export { resolveDocumentPath } from "@dashbear/document-kit/paths";
