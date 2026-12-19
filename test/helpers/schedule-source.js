// Minimal source adapter for controller tests with an in-memory store only.
export function testScheduleSource(store){
  const bot={id:'test-bot'};
  return {bot,channel:{messages:{fetch:async({message})=>{
    const p=store.metadata().flatMap(c=>c.publications).find(p=>p.messageId===message);
    if(!p)throw new Error('Missing test publication');
    return {id:message,author:bot,components:[{components:[{customId:`schedule:panel:${p.id}`}]}]};
  }}}};
}
