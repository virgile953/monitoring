import { agentConfigurationProfiles, machines } from '@monitoring/database'
import type { AgentConfigurationProfileDTO } from '@monitoring/protocol'
import { AgentConfigurationError } from './common.ts'
import {
  buildMachineConfigurationDto,
  buildOverview,
  catalogDto,
  defaultsDto,
  getDefaultsRow,
  profileDto,
  type StateRow,
} from './mappers.ts'
import type { AgentConfigurationService } from './service.ts'

export function getCatalog(_ctx: AgentConfigurationService) {
  return catalogDto()
}

export function getDefaults(ctx: AgentConfigurationService) {
  return defaultsDto(getDefaultsRow(ctx.db))
}

export function getOverview(ctx: AgentConfigurationService) {
  const machineRows = ctx.db.select().from(machines).orderBy(machines.displayName).all()
  for (const machine of machineRows) ctx.ensureState(machine.id)
  return buildOverview(ctx.db, machineRows, (id) => ctx.rawState(id) as StateRow)
}

export function getMachineConfiguration(ctx: AgentConfigurationService, machineId: string) {
  const machine = ctx.requireMachine(machineId)
  const row = ctx.ensureState(machineId)
  return buildMachineConfigurationDto(ctx.db, machine, row)
}

export function listProfiles(ctx: AgentConfigurationService): AgentConfigurationProfileDTO[] {
  return ctx.db
    .select()
    .from(agentConfigurationProfiles)
    .orderBy(agentConfigurationProfiles.name)
    .all()
    .map((row) => profileDto(ctx.db, row))
}

export function getProfile(
  ctx: AgentConfigurationService,
  profileId: string,
): AgentConfigurationProfileDTO {
  const row = ctx.getProfileRow(profileId)
  if (!row) throw new AgentConfigurationError(404, 'profile_not_found', 'Profile not found')
  return profileDto(ctx.db, row)
}
