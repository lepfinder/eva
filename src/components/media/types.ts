export interface MediaTag {
  id: string
  name: string
  kind: string
}

export interface MediaAsset {
  id: string
  filename: string
  mimeType: string
  mediaKind: string
  localPath?: string | null
  cdnUrl?: string | null
  contentHash?: string | null
  width?: number | null
  height?: number | null
  durationMs?: number | null
  fileSize?: number | null
  prompt?: string | null
  source: string
  sourceRef?: string | null
  cdnProvider?: string | null
  favorite: boolean
  notes?: string | null
  caption?: string | null
  relPath?: string | null
  originPath?: string | null
  thumbPath?: string | null
  summary?: string | null
  createdAt: number
  updatedAt: number
  tags: MediaTag[]
}

export interface AssetListResult {
  items: MediaAsset[]
  total: number
}

export interface MediaLibraryConfig {
  rootDir: string
  inboxDirName: string
  renameOnOrganize: boolean
  deleteOriginToTrash: boolean
  classifierMode: 'auto' | 'provider' | 'ollama' | 'rule' | string
}

export interface FolderNode {
  relPath: string
  name: string
  depth: number
  assetCount: number
}

export interface LibraryFoldersResult {
  rootDir: string
  inboxDir: string
  inboxPendingCount: number
  folders: FolderNode[]
}

export interface TriageItem {
  id: string
  path: string
  name: string
  isDir: boolean
  fileCount: number
  totalBytes: number
  mediaKind: string
  recommendedAction: 'flatten' | 'bundle' | 'skip' | 'sensitive' | string
  reason: string
  sensitive: boolean
  duplicateOf?: string | null
  sampleNames: string[]
  truncated: boolean
}

export interface ScanResult {
  sourceLabel: string
  sourceDir?: string | null
  items: TriageItem[]
  existingDirs: string[]
  rootDir: string
}

export interface OrganizePlanItem {
  id: string
  sourcePath: string
  displayName: string
  isBundle: boolean
  fileCount: number
  mediaKind: string
  sizeBytes: number
  duplicateOf?: string | null
  targetDir: string
  suggestedName: string
  tags: string[]
  summary: string
  reason: string
  checked: boolean
}

export interface PlanOrganizeResult {
  engineUsed: string
  fallbackReason?: string | null
  items: OrganizePlanItem[]
  existingDirs: string[]
}

export interface ExecuteOrganizeResult {
  batchId: string
  movedCount: number
  duplicateCleaned: number
  failedCount: number
  sourceTrashed: boolean
  errors: string[]
}

export interface IngestBatchSummary {
  id: string
  sourceDir: string
  mode: string
  itemCount: number
  undone: boolean
  createdAt: number
}

export function formatBytesShort(n?: number | null): string {
  if (!n || n <= 0) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}
