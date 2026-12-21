export interface DirEntry { name: string; kind: "file" | "dir" | "other" }

/**
 * Everything the indexer reads of a project. Every `path` is absolute; both separators are accepted; names compare as
 * the file system compares them. The indexer reads through one view, so that an earlier state of the same folder can
 * be indexed by answering with earlier contents where the files differed.
 */
export interface ProjectView {
  readonly root: string                        // absolute path of the project folder, "/" separators, no trailing slash
  readFile(path: string): Buffer | undefined   // undefined: no such file, or it cannot be read
  fileSize(path: string): number | undefined
  fileExists(path: string): boolean
  dirExists(path: string): boolean
  realpath?(path: string): string             // resolve links without changing the name used for the project root
  isLink?(path: string): boolean               // true for a symbolic link or directory junction
  readDir(path: string): DirEntry[] | undefined
}
