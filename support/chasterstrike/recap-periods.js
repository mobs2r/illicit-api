'use strict';
const date=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))?Date.parse(value):null;
function locktoberYear(lock={},now=new Date()){
  const start=date(lock.startDate);
  const end=lock.status==='locked'?+now:date(lock.unlockedAt)||date(lock.archivedAt);
  if(start===null||!Number.isFinite(end)||end<=start)return null;
  const last=new Date(Math.min(end,+now)-1),year=last.getUTCFullYear()-(last.getUTCMonth()<9?1:0);
  return start<Date.UTC(year,10,1)&&end>Date.UTC(year,9,1)?year:null;
}
function period(value,lock={},now=new Date()){
  const key=value||'lock';
  if(!['7','30','lock','locktober'].includes(key))throw Object.assign(Error('Choose a valid period.'),{statusCode:400});
  const lockStart=date(lock.startDate),end=new Date(+now+1).toISOString();
  if(key==='locktober'){
    const year=locktoberYear(lock,now);
    if(year===null)throw Object.assign(Error('No Locktober period for this lock yet.'),{statusCode:400});
    return {key,label:`Locktober ${year}`,year,start:new Date(Math.max(lockStart,Date.UTC(year,9,1))).toISOString(),end:new Date(Math.min(+now+1,Date.UTC(year,10,1))).toISOString()};
  }
  return {key,label:key==='lock'?'This lock':`Last ${key} days`,start:key==='lock'?(lockStart===null?null:new Date(lockStart).toISOString()):new Date(Math.max(lockStart||0,+now-Number(key)*86400000)).toISOString(),end};
}
module.exports={locktoberYear,period};
