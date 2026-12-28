'use strict';
const{test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs'),os=require('node:os'),path=require('node:path');const{spawnSync}=require('node:child_process');const Database=require('better-sqlite3');const{openStore}=require('../lib/store');
test('SQLite: one owner, consistent online backup, recoverable persisted data',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sg-store-')),backupDir=path.join(dir,'backups');let store=await openStore({dataDir:dir});
 try{const data={version:2,users:{},sessions:{},matches:{},solo:{},testMarker:'согласованный снимок'};await store.save(data);await assert.rejects(openStore({dataDir:dir}));
  const r=spawnSync(process.execPath,[path.resolve(__dirname,'../scripts/backup.js')],{env:{...process.env,DATABASE_URL:'',DATA_DIR:dir,BACKUP_DIR:backupDir},encoding:'utf8'});assert.equal(r.status,0,r.stderr);
  const files=fs.readdirSync(backupDir);assert.equal(files.length,1);const db=new Database(path.join(backupDir,files[0]),{readonly:true});assert.equal(db.pragma('integrity_check',{simple:true}),'ok');assert.deepEqual(JSON.parse(db.prepare('SELECT payload FROM game_state WHERE id=1').get().payload),data);db.close();
  await store.close();store=await openStore({dataDir:dir});assert.deepEqual(await store.load(),data);
 }finally{await store.close();fs.rmSync(dir,{recursive:true,force:true});}
});
