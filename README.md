# CrossSport Delnice

Statička aplikacija iz profesorova predloška. Koristi Firebase Authentication (Email/Password) i Firestore na projektu `crosssport-7adc8`. Aplikacija se poslužuje bez builda.

## Postavljanje

1. U Firebase konzoli otvori **Firestore Database → Rules**, zalijepi cijeli sadržaj datoteke [firestore.rules](firestore.rules) i klikni **Publish**. Email/Password mora biti uključen u Firebase Authenticationu.
2. Pushaj datoteke u korijen GitHub repozitorija. U **Settings → Pages → Build and deployment** odaberi **Deploy from a branch**, svoju granu (npr. `main`) i mapu `/ (root)`.
3. Otvori GitHub Pages poveznicu i registriraj prvi račun. U **Firestore → Data → members → dokument s UID-om tog računa** postavi `role` na string `admin` i `approved` na boolean `true`. UID možeš provjeriti u **Authentication → Users**.
4. Profesor se registrira kroz isti obrazac. U njegovu profilu u admin panelu odaberi **Administrator** i klikni **Spremi ulogu**.

Za lokalni rad iz korijena repozitorija pokreni `python -m http.server 8000` i otvori `http://localhost:8000`. Lokalna stranica koristi isti Firebase projekt.

## Instalacija aplikacije

Na GitHub Pages poveznici klikni **Instaliraj**. Chrome i Edge mogu otvoriti instalacijski prozor preglednika. Na iPhoneu u Safariju odaberi **Dijeli → Dodaj na početni zaslon**. Nakon instalacije CrossSport se otvara u vlastitom prozoru.

Za prijavu, članarinu i rezervacije potrebna je internetska veza. Pri pokretanju bez veze aplikacija prikazuje obavijest s gumbom za ponovni pokušaj.

## Korištenje

- **Uloge.** U profilu drugog korisnika odaberi **Član** ili **Administrator** i klikni **Spremi ulogu**. Dodjela uloge administratora ujedno odobrava račun. Povratak na ulogu člana zadržava postojeće odobrenje.
- **Članstvo.** Kad član plati u teretani, otvori njegov profil, odaberi **Vrijedi od** i **Vrijedi do** pa klikni **Evidentiraj uplatu**. Završni datum uključen je u članarinu. Iznos možeš upisati za evidenciju prihoda. Razdoblja koja se dodiruju ili preklapaju prikazuju se kao neprekinuta članarina.
- **Ulaz.** Član otvara **Članstvo** i pokazuje iskaznicu. QR vodi u njegov profil u admin panelu, gdje prijavljeni admin vidi valjanost i nadolazeće rezervacije.
- **Treninzi.** U admin panelu napravi grupu i dodaj termine s datumom, vremenom i brojem mjesta. Odobreni član može rezervirati i otkazati svoje mjesto. U **Prijave** vidiš popis prijavljenih.
- **Plan i napredak.** Dodijeli članu plan s do tri dana treninga. Član upisuje vlastite rezultate i označava ciljeve. Admin ručno evidentira popunjenost teretane.
- **Obavijesti.** U admin izborniku otvori **Poruka svima**, odaberi sve odobrene članove ili pojedinačne primatelje i pošalji. Poruke stižu u sandučić aplikacije.

