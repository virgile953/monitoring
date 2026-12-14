export type AnnouncementRejection = {
  code: 'unauthorized'
  message: string
  closeCode: number
  closeReason: string
}

export function announcementRejection(machine: {
  status: string
  monitoringEnabled: boolean
}): AnnouncementRejection | null {
  if (machine.status !== 'pending' && machine.status !== 'disabled' && machine.monitoringEnabled) {
    return null
  }
  return {
    code: 'unauthorized',
    message:
      machine.status === 'pending'
        ? 'Machine is awaiting administrator approval'
        : 'Machine monitoring is disabled',
    closeCode: 4003,
    closeReason: 'machine not approved',
  }
}
