'use strict';
const {randomBytes}=require('node:crypto');
function add(room,uid,text,t){
 const fail=(s,status=400)=>{const e=new Error(s);e.status=status;throw e;};
 if(!room.players.includes(uid)||room.retired?.includes(uid)||room.dismissed?.includes(uid)||room.phase==='finished')fail('Чат этой комнаты недоступен.',403);
 if(typeof text!=='string')fail('Введите текст сообщения.');
 text=text.normalize('NFC').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'').trim();
 if(!text||[...text].length>500||Buffer.byteLength(text)>2000)fail('Сообщение: от 1 до 500 символов.');
 room.chat??=[];const last=[...room.chat].reverse().find(m=>m.uid===uid);if(last&&t-last.at<750)fail('Не отправляйте сообщения слишком часто.',429);
 room.chat.push({id:randomBytes(8).toString('hex'),uid,text,at:t});room.chat=room.chat.slice(-80);room.lastActionAt=t;return {ok:true};
}
module.exports={add};
