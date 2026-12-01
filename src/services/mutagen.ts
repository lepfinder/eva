import { invoke } from '@tauri-apps/api/core'

export interface MutagenEndpoint {
  protocol?: string
  user?: string
  host?: string
  port?: number
  path?: string
  connected?: boolean
  scanned?: boolean
  directories?: number
  files?: number
  totalFileSize?: number
}

export interface MutagenIgnore {
  paths?: string[]
}

export interface MutagenSession {
  identifier: string
  name?: string
  version?: number
  creationTime?: string
  mode?: string
  alpha: MutagenEndpoint
  beta: MutagenEndpoint
  ignore?: MutagenIgnore
  paused?: boolean
  status: string
  lastError?: string
  successfulCycles?: number
}

export interface MutagenStatus {
  installed: boolean
  version?: string
  path?: string
  error?: string
}

export interface CreateSessionPayload {
  name: string
  alphaPath: string
  betaTarget: string
  syncMode?: string
  ignorePaths?: string[]
}

export interface ActionResult {
  success: boolean
  message: string
}

export interface SshHost {
  alias: string
  hostname?: string
  user?: string
}

export interface RemoteDir {
  path: string
  dirs: string[]
}

export const mutagenService = {
  getStatus(): Promise<MutagenStatus> {
    return invoke<MutagenStatus>('mutagen_get_status')
  },

  listSessions(): Promise<MutagenSession[]> {
    return invoke<MutagenSession[]>('mutagen_list_sessions')
  },

  createSession(payload: CreateSessionPayload): Promise<ActionResult> {
    return invoke<ActionResult>('mutagen_create_session', { payload })
  },

  pauseSession(session: string): Promise<ActionResult> {
    return invoke<ActionResult>('mutagen_pause_session', { session })
  },

  resumeSession(session: string): Promise<ActionResult> {
    return invoke<ActionResult>('mutagen_resume_session', { session })
  },

  flushSession(session: string): Promise<ActionResult> {
    return invoke<ActionResult>('mutagen_flush_session', { session })
  },

  resetSession(session: string): Promise<ActionResult> {
    return invoke<ActionResult>('mutagen_reset_session', { session })
  },

  terminateSession(session: string): Promise<ActionResult> {
    return invoke<ActionResult>('mutagen_terminate_session', { session })
  },

  testSsh(target: string): Promise<ActionResult> {
    return invoke<ActionResult>('mutagen_test_ssh', { target })
  },

  pickLocalDir(start?: string): Promise<string | null> {
    return invoke<string | null>('mutagen_pick_local_dir', { start: start || null })
  },

  listSshHosts(): Promise<SshHost[]> {
    return invoke<SshHost[]>('mutagen_list_ssh_hosts')
  },

  listRemoteDir(host: string, path?: string): Promise<RemoteDir> {
    return invoke<RemoteDir>('mutagen_list_remote_dir', { host, path: path || null })
  },

  makeRemoteDir(host: string, path: string): Promise<ActionResult> {
    return invoke<ActionResult>('mutagen_make_remote_dir', { host, path })
  },
}
