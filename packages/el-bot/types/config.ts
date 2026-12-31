export type BaseListenType = 'all' | 'master' | 'admin' | 'friend' | 'group'

export interface Target {
  friend?: (string | number)[]
  group?: (string | number)[]
}

export type ListenTarget = Target | (BaseListenType | string | number)[]

export type Listen = BaseListenType | ListenTarget
