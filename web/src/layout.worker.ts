// The module of the layout worker. elk-worker.min.js sees a worker scope (no document, a self) and installs on it the
// message handler that the ELK API of layout.ts talks to; this file adds nothing of its own.
import "elkjs/lib/elk-worker.min.js"
