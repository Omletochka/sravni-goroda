'use strict';
const fs=require('node:fs'),path=require('node:path');
async function main(){
 const dir=path.resolve(process.env.BACKUP_DIR||'backups');fs.mkdirSync(dir,{recursive:true,mode:0o700});
 if(process.env.DATABASE_URL)throw new Error('For PostgreSQL use pg_dump with a direct connection; see docs/DEPLOY-RU.md. This command backs up SQLite only.');
 const source=path.resolve(process.env.DATA_DIR||'data','game.sqlite');if(!fs.existsSync(source))throw new Error('SQLite database not found. Check DATA_DIR.');
 const file=path.join(dir,'sravni-'+new Date().toISOString().replace(/[:.]/g,'-')+'.sqlite');const Database=require('better-sqlite3');const db=new Database(source,{readonly:true,fileMustExist:true});
 try{await db.backup(file);fs.chmodSync(file,0o600);console.log('Backup created:',file);}finally{db.close();}
}
main().catch(e=>{console.error(e.message);process.exit(1);});
