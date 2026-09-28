'use strict';
const validCard = url => typeof url === 'string' && /^https:\/\/illicit\.up\.railway\.app\/api\/chasterstrike\/cards\/[a-f0-9]{64}\.png$/.test(url);
function sendCard(steam, steamId, url) {
  if(!validCard(url))return Promise.reject(Error('Invalid card'));
  const message=`[img src="${url}" thumbnail_src="${url}" width="1200" height="630"][url=${url}]Match card[/url][/img]`;
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Card delivery unconfirmed')),10000);
    try {
      steam._sendUnified('FriendMessages.SendMessage#1',{steamid:steamId,chat_entry_type:1,message,contains_bbcode:true},(body,header)=>{
        clearTimeout(timer);
        if(header?.proto?.eresult!==1)return reject(Error('Steam rejected card'));
        const actual=body?.modified_message||message;
        resolve({image:actual.includes('[img '),linked:actual.includes(url)});
      });
    } catch(error){clearTimeout(timer);reject(error);}
  });
}
module.exports={validCard,sendCard};
