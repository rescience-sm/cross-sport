import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
import {
    getAuth, createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut, onAuthStateChanged
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';
import {
    getFirestore, collection, doc, addDoc, getDocs, getDocFromServer, getDocsFromServer, setDoc, updateDoc, onSnapshot,
    query, where, runTransaction, serverTimestamp, Timestamp
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';

const app = initializeApp({
    apiKey: 'AIzaSyAaMp5WyFzLJb8Nnhf4soovhERXaTuGWBE',
    authDomain: 'crosssport-7adc8.firebaseapp.com',
    projectId: 'crosssport-7adc8',
    storageBucket: 'crosssport-7adc8.firebasestorage.app',
    messagingSenderId: '275651546559',
    appId: '1:275651546559:web:ba65bf7b7892d54588a50a'
});

export const auth = getAuth(app);
export const db = getFirestore(app);

export {
    createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut, onAuthStateChanged,
    collection, doc, addDoc, getDocs, getDocFromServer, getDocsFromServer, setDoc, updateDoc, onSnapshot,
    query, where, runTransaction, serverTimestamp, Timestamp
};

