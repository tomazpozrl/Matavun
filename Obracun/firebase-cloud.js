// The Firebase client configuration identifies the project. Firestore Security Rules authorize every request.
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import {
  getFirestore, doc, collection, getDocFromServer, getDocsFromServer, onSnapshot,
  runTransaction, setDoc, deleteDoc, serverTimestamp
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";

const app = initializeApp({
  apiKey: "AIzaSyD4aAZ30sypavWAxedyiSrcgDjvwK0Tg4U",
  authDomain: "matavun.firebaseapp.com",
  projectId: "matavun",
  storageBucket: "matavun.firebasestorage.app",
  messagingSenderId: "1091776574257",
  appId: "1:1091776574257:web:ae8dc96f664ea872ac7610"
});
const auth = getAuth(app);
const store = getFirestore(app);
const path = name => doc(store, "matavunData", name);
const access = email => doc(store, "matavunAccess", email);
const decode = snap => snap.exists() ? {
  revision: snap.data().revision, state: JSON.parse(snap.data().payload)
} : null;
const conflict = () => Object.assign(new Error("Medtem je druga naprava spremenila podatke."), {code:"matavun/conflict"});
const encode = state => {
  const payload = JSON.stringify(state);
  if(new TextEncoder().encode(payload).length > 900000)
    throw Error("Arhiv je prevelik za trenutno različico podatkovne zbirke. Shrani JSON.");
  return {payload, revision: state.revision, updatedAt: serverTimestamp()};
};
export const cloud = {
  onUser: cb => onAuthStateChanged(auth, cb),
  async login() {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({prompt:"select_account"});
    await signInWithPopup(auth,provider);
  },
  logout: () => signOut(auth),
  async role(user) {
    if(!user?.email || !user.emailVerified) return null;
    const snap=await getDocFromServer(access(user.email));
    return snap.exists() && ["admin","viewer"].includes(snap.data().role) ? snap.data().role : null;
  },
  watchRole(email,next,error) {
    return onSnapshot(access(email), {includeMetadataChanges:true}, s=>{
      if(!s.metadata.fromCache) next(s.exists()?s.data().role:null);
    },error);
  },
  async read(role) {return decode(await getDocFromServer(path(role==="admin"?"private":"published")));},
  watch(role, next, error) {
    return onSnapshot(path(role==="admin"?"private":"published"),{includeMetadataChanges:true},
      s=>{if(!s.metadata.fromCache && !s.metadata.hasPendingWrites) next(decode(s));},error);
  },
  async save(state,base,seed) {
    const privateDoc=path("private"), publicDoc=path("published");
    const publicState={names:state.names,rows:state.rows,drafts:{},revision:state.revision,changed:state.changed};
    const a=encode(state),b=encode(publicState);
    await runTransaction(store,async tx=>{
      const snap=await tx.get(privateDoc);
      const actual=snap.exists()?snap.data().revision:null;
      if(actual===state.revision) return;
      if(actual!==base) throw conflict();
      if(seed) {
        const backup=await tx.get(path("backup"));
        const meta=backup.exists()?backup.data():null;
        if(!meta || seed.replace) {
          if(meta?.lease && meta.leaseUntil>Date.now()) throw Error("Počakaj do konca varnostnega kopiranja na drugi napravi.");
          tx.set(path("backup"),{client:seed.client||"",id:seed.id||"",head:seed.head||"",last:seed.last||"",time:seed.time||0,lease:"",leaseUntil:0});
        }
      }
      tx.set(privateDoc,a);
      tx.set(publicDoc,b);
    });
  },
  async listViewers() {
    const result=await getDocsFromServer(collection(store,"matavunAccess"));
    return result.docs.map(d=>({email:d.id,role:d.data().role})).sort((a,b)=>a.email.localeCompare(b.email));
  },
  async addViewer(email) {
    await setDoc(access(email),{role:"viewer"});
  },
  async removeViewer(email) {await deleteDoc(access(email));},
  async backupInfo() {
    const d=await getDocFromServer(path("backup"));
    return d.exists()?d.data():null;
  },
  watchBackup(next,error) {
    return onSnapshot(path("backup"),{includeMetadataChanges:true},s=>{
      if(!s.metadata.fromCache&&!s.metadata.hasPendingWrites) next(s.exists()?s.data():null);
    },error);
  },
  async backupClaim(rev,seed,lease) {
    return runTransaction(store,async tx=>{
      const archive=await tx.get(path("private")),docRef=path("backup"),backup=await tx.get(docRef);
      if(!archive.exists()||archive.data().revision!==rev) throw conflict();
      const old=backup.exists()?backup.data():seed;
      if(old.lease && old.lease!==lease && Number(old.leaseUntil)>Date.now()) throw Error("Varnostno kopiranje poteka na drugi napravi.");
      const next={client:old.client||seed.client||"",id:old.id||"",head:old.head||"",last:old.last||"",time:old.time||0,lease,leaseUntil:Date.now()+180000};
      tx.set(docRef,next);
      return next;
    });
  },
  async backupProgress(lease,info) {
    await runTransaction(store,async tx=>{
      const d=await tx.get(path("backup"));
      if(!d.exists()||d.data().lease!==lease) throw Error("Varnostno kopiranje je bilo prekinjeno.");
      tx.update(path("backup"),{id:info.id||"",head:info.head||"",last:info.last||"",client:info.client||"",time:info.time||0});
    });
  },
  async backupFinish(lease,info) {
    return runTransaction(store,async tx=>{
      const d=await tx.get(path("backup"));
      if(!d.exists()||d.data().lease!==lease) throw Error("Prenos varnostne kopije na drugi napravi je začel novo sejo.");
      const prev=d.data();
      tx.set(path("backup"),{
        client:info.client||prev.client||"",id:info.id||"",head:info.head||"",last:info.last||"",time:info.time||0,lease:"",leaseUntil:0
      });
    });
  },
  async backupLink(info) {
    await runTransaction(store,async tx=>{
      const d=await tx.get(path("backup"));
      if(d.exists() && d.data().lease && d.data().leaseUntil>Date.now()) throw Error("Varnostno kopiranje še poteka.");
      tx.set(path("backup"),{client:info.client||"",id:info.id||"",head:info.head||"",last:info.last||"",time:info.time||0,lease:"",leaseUntil:0});
    });
  }
};
