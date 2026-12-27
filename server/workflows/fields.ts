import { companyFields, contactFields, opportunityFields, type FieldDef } from '../../shared/fields.ts'
import type { WorkflowRun } from '../../shared/types.ts'
import { AppError } from '../lib/errors.ts'
import { updateCompany } from '../services/companies.ts'
import { getContact, updateContact } from '../services/contacts.ts'
import { listFields } from '../services/fields.ts'
import { listPipelines, updateOpportunity } from '../services/opportunities.ts'
import { listTags } from '../services/tags.ts'
import { toNumber } from './text.ts'
import { dateKey, local, savedDate } from './time.ts'

const same = (...keys: string[]) => Object.fromEntries(keys.map(k => [k, k]))
/** Merge names of the built-in fields and what the services call them. Anything else is a custom field. */
const BUILT_IN: Record<string, Record<string, string>> = {
  contact: { ...same('name', 'email', 'phone', 'type', 'source', 'website', 'address1', 'city', 'state', 'country', 'timezone'), first_name: 'firstName', last_name: 'lastName', company_name: 'companyName', job_title: 'jobTitle', postal_code: 'postalCode', date_of_birth: 'dateOfBirth' },
  company: same('name', 'website', 'phone', 'email', 'industry', 'city', 'state'),
  opportunity: { ...same('name', 'status', 'source'), value: 'valueCents', expected_close_at: 'expectedCloseAt' },
}
const READ_ONLY = ['contact.created_at', 'contact.last_activity_at', 'company.created_at', 'opportunity.created_at']
const NEVER_NULL: Record<string, unknown> = { name: '', firstName: '', lastName: '', companyName: '', valueCents: 0 }

/** Every field a workflow may write to, by path. */
export function writableFields(): Map<string, FieldDef> {
  const all = { customFields: listFields(), tags: listTags(), pipelines: listPipelines() }
  return new Map([...contactFields(all), ...companyFields(all), ...opportunityFields(all)].filter(f => !f.filterOnly && !f.mergeOnly && !READ_ONLY.includes(f.path)).map(f => [f.path, f]))
}

function convert(def: FieldDef, value: unknown): unknown {
  if (value == null || value === '') return null
  const option = (v: unknown) => {
    const found = def.options?.find(o => [o.value, o.label].some(x => x.toLowerCase() === String(v).trim().toLowerCase()))
    if (def.options && !found) throw new AppError(`"${v}" is not one of the choices for ${def.label}`)
    return found?.value ?? String(v)
  }
  switch (def.kind) {
    case 'number': return toNumber(value)
    case 'money': return def.path === 'opportunity.value' ? Math.round(toNumber(value) * 100) : toNumber(value)
    case 'checkbox': return typeof value === 'boolean' ? value : /^(true|yes|y|1|on)$/i.test(String(value).trim())
    case 'select': return option(value)
    case 'multiselect': return (Array.isArray(value) ? value : String(value).split(',')).filter(v => String(v).trim()).map(option)
    case 'date': {
      const at = savedDate(value)
      if (at == null) throw new AppError(`"${value}" is not a date`)
      return def.path === 'opportunity.expected_close_at' ? at : dateKey(local(at))
    }
    default: return Array.isArray(value) ? value.join(', ') : typeof value === 'object' ? JSON.stringify(value) : String(value).trim()
  }
}

export function patchesFrom(values: Record<string, unknown>) {
  const defs = writableFields(), said: string[] = []
  const patches: Record<string, Record<string, any>> = { contact: {}, company: {}, opportunity: {} }
  for (const [path, value] of Object.entries(values)) {
    const def = defs.get(path)
    if (!def) throw new AppError(`The field ${path} was deleted`)
    const [object, key] = path.split('.')
    const builtIn = BUILT_IN[object][key], saved = convert(def, value)
    if (builtIn) patches[object][builtIn] = saved ?? NEVER_NULL[builtIn] ?? null
    else patches[object].custom = { ...patches[object].custom, [key]: saved }
    said.push(value == null || value === '' ? `${def.label} cleared` : `${def.label}: ${Array.isArray(value) ? value.join(', ') : String(value)}`)
  }
  return { patches, said }
}
export function setFields(run: WorkflowRun, values: Record<string, unknown>): string[] {
  const { patches: { contact, company, opportunity }, said } = patchesFrom(values)
  if (Object.keys(contact).length) {
    if (!run.contactId) throw new AppError('There is no contact in this automation to update')
    updateContact(run.contactId, contact)
  }
  if (Object.keys(company).length) {
    let companyId = run.contactId ? getContact(run.contactId).companyId : null
    // Naming the company is enough to add it.
    if (!companyId && run.contactId && company.name) companyId = updateContact(run.contactId, { companyName: company.name }).companyId
    if (!companyId) throw new AppError('This contact has no company to update')
    updateCompany(companyId, company)
  }
  if (Object.keys(opportunity).length) {
    if (!run.opportunityId) throw new AppError('There is no opportunity in this automation to update')
    updateOpportunity(run.opportunityId, opportunity)
  }
  return said
}
