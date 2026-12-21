// The node components of the canvas. Each draws one CanvasNode as one root element that carries the marks of the
// browser tests (data-testid, data-id, data-type, data-dim) and has exactly the size of its layout box.
import { Handle, Position, type Node, type NodeProps, type NodeTypes } from "@xyflow/react"
import type { ReactNode } from "react"
import { messages as m } from "../../../src/i18n/index.js"
import { pathCaption } from "../details.js"
import { captionRoom } from "../layout.js"
import type { CanvasNode } from "../state.js"

/** A React Flow node of the canvas: the canvas node it draws travels in `data.node`. */
export type FlowNode = Node<{ node: CanvasNode }, CanvasNode["type"]>
export type CanvasNodeProps = NodeProps<FlowNode>

const isDim = (node: CanvasNode) => node.type !== "more" && node.dim

/** The first part of the second row: a lit file or folder tells how much of the beam it holds in place of its count. */
const countText = (affected: number, count: string) => (affected > 0 ? m.ui.affectedInFile(affected) : count)

function Root({ node, width, height, className, title, children }: {
  node: CanvasNode; width?: number; height?: number; className: string; title?: string; children: ReactNode
}) {
  const dim = isDim(node)
  const fn = node.type === "function" ? node.mark : undefined
  const file = node.type === "file" || node.type === "folder" ? node.mark : undefined
  return (
    <div data-testid="node" data-id={node.id} data-type={node.type} data-dim={String(dim)}
      data-status={fn?.status} data-no-callers={fn?.noCallers}
      data-added={file?.added} data-changed={file?.changed} data-alert={file?.alert || undefined}
      className={`node ${className}${dim ? " dim" : ""}`} style={{ width, height }} title={title}>
      <Handle type="target" position={Position.Top} isConnectable={false} />
      {children}
      <Handle type="source" position={Position.Bottom} isConnectable={false} />
    </div>
  )
}

type Container = Extract<CanvasNode, { type: "file" | "folder" }>

function Heading({ node, width }: { node: Container; width?: number }) {
  const mark = node.mark
  const title = mark && m.ui.markTitle(mark.added, mark.changed, mark.alert)
  const reserved = mark ? 10 + ((mark.alert ? 1 : 0) + (mark.added ? String(mark.added).length + 1 : 0)
    + (mark.changed ? String(mark.changed).length + 1 : 0)) * 8 + 8 : 0
  const room = captionRoom(width === undefined ? undefined : width - reserved)
  const label = node.type === "folder" ? `${node.label}/` : node.label
  return (
    <div className="node-heading">
      <h2 className={node.expanded ? "frame-title label" : "label"} title={label} aria-label={label}>
        {node.type === "folder" ? pathCaption(node.label, room - 1) + "/" : pathCaption(node.label, room)}
      </h2>
      {mark && (
        <span className="marks" data-testid="marks" title={title} role="img" aria-label={title}>
          {mark.added > 0 && <span className="added">{m.ui.changeSign.added}{mark.added}</span>}
          {mark.changed > 0 && <span className="changed">{m.ui.changeSign.changed}{mark.changed}</span>}
          {mark.alert && <span className="alert">{m.ui.changeSign.alert}</span>}
        </span>
      )}
    </div>
  )
}

function Frame({ node, width, height }: { node: Container; width?: number; height?: number }) {
  const label = node.type === "folder" ? `${node.label}/` : node.label
  return (
    <Root node={node} width={width} height={height} className={`frame frame-${node.type}`} title={label}>
      <Heading node={node} width={width} />
    </Root>
  )
}

export function FileNode({ data, width, height }: CanvasNodeProps) {
  const node = data.node
  if (node.type !== "file") return null
  if (node.expanded) return <Frame node={node} width={width} height={height} />
  return (
    <Root node={node} width={width} height={height} className={`box file${node.isTest ? " test" : ""}`} title={node.label}>
      <Heading node={node} width={width} />
      <div className="row">
        <span>{countText(node.affected, m.ui.functionCount(node.functions))}</span>
        {node.entryPoints > 0 && <span className="entry-count" title={m.ui.entryPointCount(node.entryPoints)}>▶ {node.entryPoints}</span>}
        {node.isTest && <span className="test-mark">{m.ui.testFile}</span>}
      </div>
    </Root>
  )
}

export function FolderNode({ data, width, height }: CanvasNodeProps) {
  const node = data.node
  if (node.type !== "folder") return null
  if (node.expanded) return <Frame node={node} width={width} height={height} />
  return (
    <Root node={node} width={width} height={height} className="folder" title={`${node.label}/`}>
      <div className="folder-tab" />
      <div className="box folder-body">
        <Heading node={node} width={width} />
        <div className="row"><span>{countText(node.affected, m.ui.fileCount(node.files))}</span></div>
      </div>
    </Root>
  )
}

export function FunctionNode({ data, width, height }: CanvasNodeProps) {
  const node = data.node
  if (node.type !== "function") return null
  const { status, noCallers } = node.mark ?? {}
  const callersTitle = noCallers === "sure" ? m.changes.noCallers.local : m.ui.possiblyUnused
  return (
    <Root node={node} width={width} height={height} className={`box function${node.isTarget ? " target" : ""}`} title={node.label}>
      {status && <span className="sign" data-testid="sign" title={m.changes.status[status]} role="img"
        aria-label={m.changes.status[status]}>{m.ui.changeSign[status]}</span>}
      {noCallers && <span className="sign no-callers" title={callersTitle} role="img" aria-label={callersTitle}>
        {m.ui.changeSign.noCallers}
      </span>}
      <div className="label">
        {node.label}
        {node.dynamicCalls > 0 && <span className="warn" title={m.ui.dynamicCalls(node.dynamicCalls)}> ⚠</span>}
      </div>
    </Root>
  )
}

export function EntryNode({ data, width, height }: CanvasNodeProps) {
  const node = data.node
  if (node.type !== "entry") return null
  const text = `${m.ui.entryKind[node.kind]} ${node.label}`
  return (
    <Root node={node} width={width} height={height} className="pill entry" title={text}>
      <div className="label"><span className="entry-mark">▶</span> {text}</div>
    </Root>
  )
}

export function MoreNode({ data, width, height }: CanvasNodeProps) {
  const node = data.node
  if (node.type !== "more") return null
  // A beam or changes node opens the next page. The one inside a file only counts the hidden functions.
  return (
    <Root node={node} width={width} height={height} className={`pill more${node.direction === "file" ? "" : " opens"}`} title={node.label}>
      <div className="label">{node.label}</div>
    </Root>
  )
}

export const nodeTypes: NodeTypes = {
  folder: FolderNode, file: FileNode, function: FunctionNode, entry: EntryNode, more: MoreNode,
}
