// Read-only selection evidence. Never serialize a provider row or unknown field.
export const controlProjectId = 'efbzvt9xba8c7om7od49smet';
const names = ['fbmn-order', 'fbmn-control'];
export const validProjectId = value => typeof value === 'string' && /^(?:proj_)?[a-z0-9]{16,40}$/.test(value);
const canonicalId = value => validProjectId(value) ? value.replace(/^proj_/, '') : null;
const publicId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(value) ? value : null;
const publicName = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_. -]{0,79}$/.test(value) ? value : null;

export function selectionEvidence(all) {
  if (!Array.isArray(all) || all.length > 1000) return {invalidList:true};
  const matching = name => all.filter(p => p && typeof p === 'object' && !Array.isArray(p) && p.name === name);
  return {
    totalProjects:all.length,
    expected:names.map(name => {
      const exact = matching(name);
      const variants = all.filter(p => typeof p?.name === 'string' && p.name !== name && p.name.toLowerCase() === name);
      return {name, exactNameMatches:exact.length, caseOnlyMatches:variants.length,
        idFormats:exact.map(p => validProjectId(p.id) ? 'supported' : 'unsupported').slice(0,10)};
    }),
    // Only known Control ID or explicitly FBMN-named public metadata is emitted.
    // Other workspaces/projects and all extra properties stay out of the log.
    fbmnCandidates:all.filter(p => p && typeof p === 'object' && !Array.isArray(p) &&
      (canonicalId(p.id) === controlProjectId || (typeof p.name === 'string' && /^fbmn(?:[- _]|$)/i.test(p.name))))
      .slice(0,20).map(p => ({name:publicName(p.name),id:publicId(p.id),idSupported:validProjectId(p.id)})),
  };
}

export class ProjectSelectionError extends Error {
  constructor(code, all, target) {
    const safeCode=new Set(['invalid_inventory_shape','project_not_found','project_name_ambiguous',
      'project_id_invalid','control_project_mismatch','project_alias_collision']).has(code)?code:'internal_error';
    super(safeCode);
    this.code=safeCode;
    this.phase='projects';
    this.target=names.includes(target)?target:undefined;
    this.selection=selectionEvidence(all);
  }
}
export function selectProjects(all, expected=names) {
  const fail=(code,target)=>{throw new ProjectSelectionError(code,all,target);};
  if (!Array.isArray(all) || all.length > 1000) fail('invalid_inventory_shape');
  if(!Array.isArray(expected)||expected.length<1||expected.length>2||
    new Set(expected).size!==expected.length||expected.some(name=>!names.includes(name))) fail('invalid_inventory_shape');
  const projects=expected.map(name=>{
    const selected=all.filter(p=>p && typeof p === 'object' && !Array.isArray(p) && p.name===name);
    if(selected.length===0) fail('project_not_found',name);
    if(selected.length!==1) fail('project_name_ambiguous',name);
    if(!validProjectId(selected[0].id)) fail('project_id_invalid',name);
    const id=selected[0].id;
    if(name==='fbmn-control' && canonicalId(id)!==controlProjectId) fail('control_project_mismatch',name);
    return {name,id};
  });
  if(new Set(projects.map(p=>canonicalId(p.id))).size!==projects.length) fail('project_alias_collision');
  return projects;
}
