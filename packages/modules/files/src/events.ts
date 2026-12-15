export type FilesEvent =
  | { type: 'files.uploaded'; fileId: string; entityType: string; entityId: string }
  | { type: 'files.deleted'; fileId: string };
