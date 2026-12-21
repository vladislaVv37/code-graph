import { posix } from "node:path"
import type ts from "typescript"
import type { EntryPoint } from "../../model.js"
import type { NodeTable } from "../nodes.js"
import type { Packages } from "./packages.js"
import type { ProgramBundle } from "../program.js"
import type { ProjectConfig } from "../projectConfig.js"
import type { Resolver } from "../resolve.js"
import type { ScannedFile } from "../scan.js"

export interface DetectorContext {
  rootDir: string
  bundle: ProgramBundle
  files: ScannedFile[]
  table: NodeTable
  resolver: Resolver
  config: ProjectConfig
  responseParameters?: Set<ts.ParameterDeclaration> // bindings seen in Express handlers, never inferred from the name
  packageJson: Record<string, unknown> | null     // package.json from the project root
  packages: Packages
  importedFiles: Set<string>                      // imports from non-test files only
  valueImportedFiles: Set<string>                 // files another project file imports a value from
}

export interface EntryPointDetector { name: string; detect(ctx: DetectorContext): EntryPoint[] }

/** A path as written in package.json or in the config file, made project-relative: `/` separators, no leading `./`. */
export function projectPath(written: string): string {
  return posix.normalize(written.replace(/\\/g, "/")).replace(/^(\.\/)+/, "")
}
