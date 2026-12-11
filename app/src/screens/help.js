/* Mehr → Hilfe und Mehr → Rechtliche Hinweise.
 * Zwei Fassungen je Seite (data-lang-block="de" / "en"); sichtbar ist die
 * der eingestellten Sprache (styles.css). Keine Satz-Übersetzung
 * (data-no-i18n), die englischen Texte stehen hier selbst. */

const SITE = "https://andromeda-explorer.com";
const MAIL = "support.andromeda-explorer@protonmail.com";
const SOURCE = "https://github.com/Andromeda1170/Andromeda-Explorer";

const HELP_DE = `
<h3>Inhalt</h3>
<ol class="help-toc">
  <li><a href="#h-de-areas">Bereiche</a></li>
  <li><a href="#h-de-offline">Offline-Karten</a></li>
  <li><a href="#h-de-map">Karte</a></li>
  <li><a href="#h-de-search">Suche</a></li>
  <li><a href="#h-de-plan">Planen</a></li>
  <li><a href="#h-de-nav">Navigation</a></li>
  <li><a href="#h-de-rec">Aufnahmen</a></li>
  <li><a href="#h-de-tours">Touren</a></li>
  <li><a href="#h-de-editor">TourPacks erstellen</a></li>
  <li><a href="#h-de-account">Konto und Hochladen</a></li>
  <li><a href="#h-de-places">Gespeicherte Orte</a></li>
  <li><a href="#h-de-settings">Einstellungen</a></li>
</ol>

<h3 id="h-de-areas">Bereiche</h3>
<ul>
  <li><b>Karte:</b> Ansicht der Umgebung, Suche, Abruf von Details zu Orten und Wegen sowie Start einer Aufnahme.</li>
  <li><b>Touren:</b> gespeicherte Touren (TourPacks), geplante Routen und der Bereich „Entdecken“ zur Suche nach weiteren Touren.</li>
  <li><b>Planen:</b> Planung eigener Routen.</li>
  <li><b>Aufnahmen:</b> aufgezeichnete Strecken mit Zeit, Tempo und Höhenmetern.</li>
  <li><b>Mehr:</b> Offline-Karten-Verwaltung, gespeicherte Orte, Navigation von GPX-Dateien, TourPack-Editor, Konto, Einstellungen und Hilfe.</li>
</ul>

<h3 id="h-de-offline">Offline-Karten</h3>
<p>Unter <b>Mehr → Offline-Karten</b> ist die Weltkarte in Felder von je 5 Grad Länge und Breite unterteilt. Durch Antippen lässt sich ein Feld herunterladen. Jedes Feld umfasst die Grundkarte, Höhendaten, Wanderwege und Radrouten, die Daten für die Suche sowie die Daten für die Routenberechnung.</p>
<p>Liegt für ein installiertes Feld eine neuere Fassung vor, erscheint ein entsprechender Hinweis auf der Karte und in der Liste. Da die Offline-Karten einen beträchtlichen Umfang aufweisen, empfiehlt sich für das Herunterladen eine WLAN-Verbindung oder eine Datenverbindung ohne Volumenbegrenzung.</p>
<p>Für die detaillierte Karte, Suche, Routenplanung und Navigation ist eine installierte Offline-Karte erforderlich. In Gebieten ohne Offline-Karte zeigt die App nur eine grobe Übersichtskarte mit Ländern und Staatsgrenzen.</p>

<h3 id="h-de-map">Karte</h3>
<ul>
  <li><b>Antippen</b> eines Symbols (Hütte, Gipfel, Trinkwasser …) oder eines Weges zeigt die zugehörigen Angaben, darunter Name, Markierung, SAC-Skala, Sichtbarkeit, Belag und Zugangsbeschränkungen. Wo in OpenStreetMap eingetragen, stehen bei Gasthäusern, Hütten, Unterkünften, Geschäften, Ärzten und Sehenswürdigkeiten auch Öffnungszeiten, Telefonnummer und Website, bei Ärzten die Fachrichtung, bei Parkplätzen Gebühr und Höchstparkdauer, bei Toiletten die Gebühr. Auf der Karte und bei Suchtreffern zeigt eine goldene Münze eine Gebühr, eine grüne, durchgestrichene Münze keine Gebühr und eine blaue Uhr eine begrenzte Parkdauer. Fehlt die Angabe, steht „unbekannt“. Diese Angaben haben den Stand der Offline-Karte.</li>
  <li><b>Langes Drücken</b> auf eine Stelle öffnet ein Menü mit den Optionen, den Ort zu speichern, ihn als Abstecher anzusteuern oder eine Routenplanung zu beginnen beziehungsweise fortzusetzen. Ortsnamen auf der Karte lassen sich ebenfalls antippen.</li>
  <li><b>Kartenebenen</b> (Knopf rechts unten, oberhalb des Standort-Knopfs): Wanderwege nach Schwierigkeit, Wander- und Radrouten, Symbole, gespeicherte Orte, Höhenlinien und Höhenschraffur lassen sich einzeln ein- und ausblenden.</li>
  <li><b>Standort-Knopf:</b> Antippen zentriert die Karte auf den eigenen Standort. Langes Drücken bietet die Modi „Dem Standort folgen“ und „Karte nach dem Kompass drehen“. Ein Verschieben der Karte oder erneutes Antippen beendet das Folgen.</li>
  <li><b>Kompass-Knopf:</b> richtet die Karte wieder nach Norden aus.</li>
</ul>

<h3 id="h-de-search">Suche</h3>
<p>Das Suchfeld am oberen Bildschirmrand durchsucht Orte, Gipfel, Hütten, Straßen und Adressen in den installierten Offline-Karten. Unterhalb der Suchleiste stehen Kategorien für die Umgebungssuche zur Verfügung, beispielsweise Trinkwasser, Hütten oder Gasthäuser, außerdem markierte Wander- und Radwege in der Nähe.</p>
<p>Auch Anfragen aus mehreren Wörtern werden ausgewertet, etwa „Hütten in der Nähe“ oder „Trinkwasser entlang der Route“. Ein Umschalter oben legt fest, wo Kategorien und Suchanfragen suchen: „In der Nähe“ (um den eigenen Standort), „Kartenausschnitt“ (im sichtbaren Ausschnitt der Karte) und, wenn eine Route geplant, eine Tour geöffnet oder eine Navigation aktiv ist, „Entlang der Route“. Bei „Entlang der Route“ legt eine Auswahl darunter fest, wie weit ein Treffer höchstens neben der Route liegen darf (100 m bis 1 km, voreingestellt 400 m). Nach „Auf der Karte zeigen“ führt ein Tippen auf den Hinweis oben (etwa „7 × Trinkwasser“) zurück zur Liste. Der Knopf „Online suchen“ richtet die Anfrage an Nominatim, den Suchdienst von OpenStreetMap. Mit „auf der Karte“ oder „im Kartenausschnitt“ am Ende, etwa „Friedhof im Kartenausschnitt“, wird nur im sichtbaren Kartenausschnitt gesucht. Dasselbe gilt für Kategorien, wenn oben „Kartenausschnitt“ gewählt ist.</p>
<p>Markierte Wander- und Radwege werden bei „Kartenausschnitt“ im sichtbaren Ausschnitt gesucht, sonst im Umkreis von 5 bis 12 km. Über der Liste lässt sich nach lokalen, regionalen und nationalen Wegen filtern, auch mehrere zugleich. National umfasst auch internationale Wege. Mehrere Wege erscheinen auf der Karte in jeweils eigener Farbe. Wo sie denselben Weg nutzen, verlaufen die Linien parallel nebeneinander. Nach dem Schließen einer einzeln hervorgehobenen Route bleiben die übrigen Treffer hervorgehoben.</p>
<p>Ohne eigene Kachel, aber über die Textsuche zu finden: <b>Sport &amp; Freizeit</b> (Schwimmbad, Golfplatz, Skilift, Fußball- und Tennisplatz, Sportanlage, Minigolf, Zoo und Tierpark, Freizeitpark) und <b>Öffentliches</b> (Friedhof, Schule, Kindergarten, Uni und Hochschule, Bibliothek, Gemeindeamt, Post, Feuerwehr, Theater, Kino), etwa „Friedhof in Markt Allhau“ oder „Skilift entlang der Route“. Welche davon auf der Karte stehen, legt der Kartenebenen-Dialog fest.</p>

<h3 id="h-de-plan">Planen</h3>
<ul>
  <li><b>Bewegungsart:</b> Der Knopf links über dem Planer zeigt die gewählte Bewegungsart. Ein Tippen darauf öffnet die Auswahl: Wandern, Laufen, Trekkingrad, Rennrad sowie gegebenenfalls eigene BRouter-Profile.</li>
  <li><b>Kartenebenen</b> und <b>ganze Route zeigen:</b> die beiden runden Knöpfe rechts über dem Planer.</li>
  <li><b>Punkte setzen:</b> Ein Wegpunkt entsteht durch langes Drücken auf die Karte. Im Modus „Schnelles Planen“ (in den Einstellungen oder im Planer unter „Route …“) genügt eine kurze Berührung. Eine kurze Berührung der berechneten Route fügt an dieser Stelle einen Zwischenpunkt ein.</li>
  <li><b>Punkte bearbeiten:</b> Gedrückt halten und Ziehen verschiebt einen Punkt. Ein Tippen auf einen Punkt bietet die Optionen Entfernen, „Off-Grid“ (Luftlinie für weglose Abschnitte) und „Zurück zum Start“.</li>
  <li><b>Parameter:</b> Tempo, höchste SAC-Stufe und Kriterien der Wegwahl (Wald, Gewässer, Lärm meiden, möglichst schnell am Ziel …). Schlecht sichtbare Wege gelten sonst als T4 bis T6 und sind damit meist ausgeschlossen. Mit „Schlecht sichtbare Wege zulassen“ erhalten sie nur einen Aufschlag. Die Ausgangswerte sind unter Einstellungen → Standard-Planungsparameter festgelegt. Änderungen im Planer betreffen ausschließlich die aktuelle Planung.</li>
  <li><b>Gehzeit:</b> Grundlage ist die Zeit von BRouter. Abschnitte schwieriger als T3 werden nach DIN 33466 berechnet (4 km pro Stunde waagrecht, 300 Höhenmeter pro Stunde im Aufstieg, 500 im Abstieg, der kleinere Wert zur Hälfte addiert). Ab T3 und bei schlecht sichtbaren Wegen kommt ein Aufschlag hinzu, bei T6 das 1,5-Fache. Das Tempo im Planer skaliert das Ergebnis.</li>
  <li><b>Alpine Route:</b> Führt die Route über Wege schwieriger als T3, erscheint über der Karte der rote Hinweis „Alpine Route“. Ein Tippen darauf zeigt Erläuterungen, vor dem Start der Navigation erscheint derselbe Hinweis noch einmal. Dasselbe gilt für Touren mit solchen Abschnitten.</li>
    <li><b>Route …:</b> nach Themen geordnet. <i>Ansehen:</i> Höhenprofil, Wege und Untergrund (Wegtypen und Beläge), Anfahrt zum Start mit einer anderen App. <i>Speichern und teilen:</i> Route speichern, Plan teilen (Plandatei mit bis zu 200 Wegpunkten und sämtlichen Einstellungen), Link teilen (mit bis zu 60 Wegpunkten, auf der Website zu öffnen), GPX exportieren. <i>Öffnen:</i> Plandatei oder GPX-Datei laden und nachplanen. <i>Bearbeiten:</i> Richtung umkehren, Sperrgebiete, automatische Zwischenpunkte ein- oder ausblenden. Dazu der Schalter „Schnelles Planen“.</li>
  <li><b>Sperrgebiete:</b> Unter „Route …“ → „Sperrgebiete“ lassen sich Kreise und Flächen festlegen, durch die die Route nicht führen soll, etwa wegen einer Wegsperre. Ein neues Gebiet erscheint in der Kartenmitte. Der Mittelpunkt verschiebt das Gebiet, beim Kreis stellen Randpunkt oder Regler den Radius ein. Bei Flächen lassen sich die Eckpunkte ziehen, langes Drücken auf eine Kante fügt einen Eckpunkt ein, ein Tipp auf einen Eckpunkt entfernt ihn. Sperrgebiete gehören zur Planung, werden mit der Route und in Plandateien gespeichert und gelten auch für die Neuberechnung während der Navigation. Liegt ein Punkt der Route in einem Sperrgebiet, bleibt dieses unberücksichtigt. Off-Grid-Abschnitte sind davon nicht betroffen.</li>
  <li><b>Einklappen:</b> Nach unten wischen oder den Griff antippen lässt nur die Kennzahlen stehen. Die Karte wird größer.</li>
  <li><b>Entlang eines markierten Weges:</b> Nach dem Antippen eines Wander- oder Radweges auf der Karte führt „Route planen“ zu einem Assistenten. Dieser erfragt die Art der Tour (gesamte Strecke, Teilstück oder Rundtour), den Startpunkt (etwa einen Parkplatz oder eine Haltestelle) und das Ziel.</li>
</ul>
<p>Gespeicherte Routen sind unter <b>Touren → Geplante Routen</b> abgelegt.</p>

<h3 id="h-de-nav">Navigation</h3>
<p>„Navigieren“ startet die Navigation entlang einer geplanten Route, einer gespeicherten Route oder einer Tour. Die App kündigt Abbiegungen und Wegpunkte an, warnt beim Verlassen der Route und berechnet auf Wunsch ab dem aktuellen Standort eine neue Route. Bei Touren führt die Neuberechnung zur Tour zurück.</p>
<p>Liegt der eigene Standort beim Start mehr als 50 m neben der Route, fragt die App nach der Anreise: „Zum Start navigieren“, „Zum nähesten Punkt navigieren“ (überspringt den Teil davor) oder „Selbstständig anreisen“. Bei der selbstständigen Anreise beginnt die Navigation, sobald die Route erreicht ist, etwa nach der Fahrt mit dem Auto zum Ausgangspunkt. „Anreise mit Navi-App“ übergibt den Startpunkt an eine andere App. „Anreiseart ändern“ öffnet den Dialog erneut, bis die Route erreicht ist. Bis dahin zeigen die Datenfelder die Werte des Zustiegs (zu Fuß) bzw. der Anfahrt (Rad), bei selbstständiger Anreise ausgegraut die Werte der ganzen Tour. Während eines Zustiegs, einer Anfahrt oder eines Abstechers dient die Route nur als Orientierung: Abschnitte, die dabei über die Route führen, zählen nicht als zurückgelegt, Wegpunkte werden erst auf der Route angesagt. Wer vom Zustieg, von der Anfahrt oder vom Abstecher abweicht, bekommt nach einigen Sekunden einen neu berechneten Weg zum selben Ziel. Wer dabei anderswo auf die Route kommt, wird ab dort geführt, außer beim gewählten Weg zum Start.</p>
<p>Liegt der Standort bis 200 m neben der Route, prüft die App zuerst still, ob ein Weg dorthin führt. Ist der einzige Weg ein großer Umweg, etwa weil der Standort an einem privaten Weg liegt, beginnt die Navigation ohne Anreise-Dialog. Bringt ein Neuberechnen dieselbe Route oder nur einen Umweg, bleibt die bisherige Route ohne Ansage bestehen. Neu gerechnet wird dann erst nach etwa 30 m Bewegung.</p>
<p><b>GPX-Dateien</b> lassen sich ohne Nachplanen navigieren (Mehr → GPX-Datei navigieren), auch in umgekehrter Richtung. Enthält die Datei Abbiegeanweisungen, etwa aus einem Export des Planers, werden diese angesagt. Andernfalls werden die Hinweise aus der Form des Tracks abgeleitet und sind ungenauer. Eine GPX-Datei, die aus einer anderen App mit dem Andromeda-Explorer geöffnet wird, lässt sich wahlweise im Planer nachplanen oder direkt navigieren.</p>
<p>Während der Navigation lässt sich ein Ort als Abstecher ansteuern (langes Drücken → „Dorthin navigieren“). Dabei wird der laufenden Navigation eine zweite überlagert. Mit „Bei Annäherung melden“ im selben Menü und bei Suchtreffern kündigen Warnton und Sprachansage einen Ort an, sobald er näher als 150 m (Laufen 200 m, Rad 300 m) liegt. Auf der Karte ist er mit einer Glocke markiert. Die Einstellungen der Navigation (Ansagen, Warnton, Bildschirm, Stromsparen, Kartendrehung, Neuberechnung) werden je Fortbewegungsart gespeichert. Die Navigation läuft auch bei ausgeschaltetem Bildschirm weiter.</p>

<h3 id="h-de-rec">Aufnahmen</h3>
<p>Der Knopf „Aufzeichnen“ auf der Karte startet eine Aufnahme. Diese läuft im Hintergrund und bei ausgeschaltetem Bildschirm weiter. Die Benachrichtigung zeigt dabei Zeit und Strecke an. Pausieren und Beenden erfolgen über denselben Knopf.</p>
<p>Die <b>Tacho-Ansicht</b> stellt Tempo, Zeit, Strecke und Höhenmeter in großer Schrift dar. Nach dem Speichern werden die Kennzahlen der Aufnahme berechnet, und der Tempoverlauf lässt sich farbig auf der Karte darstellen. Zudem stehen GPX-Export, Nachplanen im Planer und die Übernahme in ein TourPack zur Verfügung. Auf Wunsch wird jede Navigation automatisch aufgezeichnet.</p>

<h3 id="h-de-tours">Touren</h3>
<ul>
  <li><b>Touren:</b> gespeicherte TourPacks mit Beschreibung, Wegpunkten und Fotos.</li>
  <li><b>Geplante Routen:</b> im Planer gespeicherte Routen.</li>
  <li><b>Entdecken:</b> Suche nach Touren beim Tourhoster, nach Namen oder im Umkreis des Standorts beziehungsweise eines Ortes, mit Filtern für Art, Länge und Rundtouren. „Auf der Karte“ stellt alle Touren im Kartenausschnitt als Linien dar. Ein Antippen öffnet die jeweilige Tour, und der Hinweis am oberen Rand listet sämtliche Touren des Ausschnitts auf.</li>
  <li>Eine geöffnete Tour lässt sich <b>herunterladen</b> und steht anschließend unter Touren zur Verfügung. Von dort aus lassen sich die Navigation oder der Planer öffnen.</li>
  <li>Für umfangreiche Listen stehen <b>Ordner</b>, eine Suchfunktion und verschiedene Sortierungen zur Verfügung (Menü ⋮).</li>
</ul>
<p>.tourpack-, .tourplan- und .gpx-Dateien lassen sich unmittelbar aus einer Nachricht oder E-Mail öffnen. TourPacks zudem über Mehr → TourPack-Datei öffnen.</p>
<p><b>Mehr → Link öffnen</b> übernimmt Links der Website: Ein Link des Routenplaners öffnet die Route mit Profil, Parametern und Wegpunkten im Planer, ein Link zu einer Tour (…/tourpack/… oder tourpack-viewer.html?open=…) öffnet die Tour. Tour-Links werden nur von eingetragenen Tourhostern angenommen.</p>

<p><b>Auf Aktualität prüfen</b> (Mehr … einer geöffneten Tour) plant die Route der Tour auf dem Wegenetz der installierten Offline-Karte nach und vergleicht beide. Die Prüfroute lässt dabei alle Wege bis T6 zu und berücksichtigt keine Vorlieben. Gemeldet werden ein abweichender Verlauf, gesperrte Wege, Baustellen und aufgelassene Wege auf der Prüfroute, eine geänderte SAC-Einstufung sowie deutliche Unterschiede bei Länge und Anstieg. Die Hinweise erscheinen nummeriert auf der Karte und im Panel der Tour. Gespeichert wird nichts.</p>
<p>Geprüft wird nur die Übereinstimmung mit der installierten Offline-Karte. Diese gibt den OpenStreetMap-Stand zum Zeitpunkt ihres Downloads wieder. Ist dieser Stand veraltet, sagt die Prüfung über spätere Änderungen nichts aus. Sperren, Schäden oder der Zustand eines Weges vor Ort sind im Kartenmaterial oft nicht oder erst später erfasst.</p>
<p>Ist eine Tour älter als ein Jahr, bietet die App vor dem Navigieren die Prüfung an. Dieser Hinweis lässt sich unter Einstellungen → Hinweis bei älteren Touren abschalten.</p>

<h3 id="h-de-editor">TourPacks erstellen</h3>
<p>Unter <b>Mehr → TourPacks erstellen und bearbeiten</b> entsteht aus einer Planung, einer gespeicherten Route, einer Aufnahme oder einer GPX-Datei ein TourPack mit Titel, Beschreibung, Schwierigkeitsangaben, Wegpunkten und Fotos. Fotos werden dabei verkleinert und ohne Standort- und Kameradaten gespeichert.</p>
<p>Aufnahmen und GPX-Dateien werden mit BRouter nachgeplant, damit die Navigation Abbiegehinweise ansagen kann. Die Region (Bezirk, Bundesland) lässt sich online ermitteln, wodurch die Tour in der Regionssuche auffindbar wird. Ein fertiges TourPack kann gespeichert, als Datei geteilt oder hochgeladen werden.</p>

<h3 id="h-de-account">Konto und Hochladen</h3>
<p>Das Hochladen setzt ein Konto beim Tourhoster voraus (Mehr → Konto oder direkt im Upload-Dialog). Ein Konto besteht aus einem vergebenen Namen und einem geheimen Schlüssel. Die App speichert beides. Für die Anmeldung auf einem weiteren Gerät oder auf der Website empfiehlt sich eine gesonderte Aufbewahrung des Schlüssels.</p>
<p>Touren neuer Konten werden vor der Veröffentlichung kurz gesichtet. Eigene Touren lassen sich jederzeit ersetzen oder löschen. Ein weiteres Gerät wird über einen kurzen Code verbunden („Gerät verbinden“).</p>

<h3 id="h-de-places">Gespeicherte Orte</h3>
<p>Orte aus der Suche, von Kartensymbolen oder aus einem langen Druck auf die Karte lassen sich speichern, in Kategorien ordnen und als GPX-Datei teilen. Auf Wunsch erscheinen sie als eigene Kartenebene.</p>

<h3 id="h-de-settings">Einstellungen</h3>
<p>Unter Mehr → Einstellungen finden sich unter anderem Sprache, Tag- und Nachtdarstellung, Standortquelle (nur GPS oder GPS mit WLAN), die Farbgebung der Wander- und Radwege, Kartensymbole, Standard-Planungsparameter, die Kompasskalibrierung, die automatische Aufnahme, Ordner, eigene BRouter-Profile, eigene Kartensegmente und Tourhoster.</p>
<p><b>Daten übertragen:</b> „Daten exportieren“ sichert Touren, Routen, Aufnahmen, Orte und Einstellungen in einer Datei, wobei sich die einzelnen Bestandteile auswählen lassen. „Daten importieren“ übernimmt eine solche Datei, etwa auf einem neuen Gerät. Bereits vorhandene Einträge werden dabei übersprungen. Offline-Karten und das Konto sind nicht enthalten: Die Karten werden auf dem neuen Gerät erneut heruntergeladen, für das Konto genügt dort die Anmeldung mit Name und Schlüssel.</p>
`;

const HELP_EN = `
<h3>Contents</h3>
<ol class="help-toc">
  <li><a href="#h-en-areas">Sections</a></li>
  <li><a href="#h-en-offline">Offline maps</a></li>
  <li><a href="#h-en-map">Map</a></li>
  <li><a href="#h-en-search">Search</a></li>
  <li><a href="#h-en-plan">Planning</a></li>
  <li><a href="#h-en-nav">Navigation</a></li>
  <li><a href="#h-en-rec">Recordings</a></li>
  <li><a href="#h-en-tours">Tours</a></li>
  <li><a href="#h-en-editor">Creating TourPacks</a></li>
  <li><a href="#h-en-account">Account and uploading</a></li>
  <li><a href="#h-en-places">Saved places</a></li>
  <li><a href="#h-en-settings">Settings</a></li>
</ol>

<h3 id="h-en-areas">Sections</h3>
<ul>
  <li><b>Map:</b> view of the surroundings, search, details on places and trails, and starting a recording.</li>
  <li><b>Tours:</b> saved tours (TourPacks), planned routes and the “Discover” section for finding further tours.</li>
  <li><b>Plan:</b> planning of own routes.</li>
  <li><b>Recordings:</b> recorded tracks with time, speed and elevation gain.</li>
  <li><b>More:</b> offline map management, saved places, navigation of GPX files, TourPack editor, account, settings and help.</li>
</ul>

<h3 id="h-en-offline">Offline maps</h3>
<p>Under <b>More → Offline maps</b> the world map is divided into tiles of 5 degrees of longitude and latitude each. Tapping a tile allows it to be downloaded. Each tile comprises the base map, elevation data, hiking trails and cycle routes, the search data and the data for route calculation.</p>
<p>When a newer version is available for an installed tile, a corresponding notice appears on the map and in the list. Since the offline maps are of considerable size, a Wi-Fi connection or a data connection without a data cap is recommended for downloading.</p>
<p>The detailed map, search, route planning and navigation require an installed offline map. In areas without an offline map, the app shows only a coarse overview map with countries and national borders.</p>

<h3 id="h-en-map">Map</h3>
<ul>
  <li><b>Tapping</b> a symbol (hut, peak, drinking water …) or a trail shows the associated information, including name, waymark, SAC scale, visibility, surface and access restrictions. Where entered in OpenStreetMap, restaurants, huts, accommodation, shops, doctors and sights also show opening hours, phone number and website, doctors the speciality, car parks the fee and maximum parking time, toilets the fee. On the map and for search results, a gold coin marks a fee, a green crossed-out coin no fee and a blue clock a limited parking time. Missing details are shown as unknown. These details reflect the state of the offline map.</li>
  <li><b>A long press</b> on a spot opens a menu with the options to save the place, to visit it as a detour or to start or continue route planning. Place names on the map can be tapped as well.</li>
  <li><b>Map layers</b> (button at the bottom right, above the location button): hiking trails by difficulty, hiking and cycle routes, symbols, saved places, contour lines and hillshading can be shown or hidden individually.</li>
  <li><b>Location button:</b> tapping centres the map on the own location. A long press offers the modes “Follow location” and “Rotate map with the compass”. Moving the map or tapping again ends following.</li>
  <li><b>Compass button:</b> aligns the map to the north again.</li>
</ul>

<h3 id="h-en-search">Search</h3>
<p>The search field at the top of the screen searches places, peaks, huts, streets and addresses in the installed offline maps. Below the search bar, categories for the nearby search are available, such as drinking water, huts or inns, as well as waymarked hiking and cycle routes nearby.</p>
<p>Queries consisting of several words are evaluated as well, in English and German, for example “huts along the route”, “nearest pharmacy” or “peaks above 2000 m near Schladming”. A switch at the top sets where categories and queries search: “Nearby” (around the own position), “Map view” (within the visible part of the map) and, when a route is planned, a tour is open or navigation is active, “Along the route”. With “Along the route”, a choice below sets how far a result may be off the route at most (100 m to 1 km, 400 m by default). After “Show on the map”, tapping the notice at the top (such as “7 × Drinking water”) leads back to the list. The “Search online” button sends the query to Nominatim, the search service of OpenStreetMap. With “on the map” or “in the map view” at the end, such as “cemetery in the map view”, only the visible map view is searched. The same applies to categories when “Map view” is selected at the top.</p>
<p>Marked hiking and cycling routes are searched within the visible map area when “Map view” is selected, otherwise within 5 to 12 km. Above the list, local, regional and national routes can be selected, also several at once. National includes international routes. Several routes appear on the map in individual colours. Where they share the same path, the lines run in parallel. After closing a single highlighted route, the remaining results stay highlighted.</p>
<p>Without their own tile, but available via the text search: <b>sport &amp; leisure</b> (swimming pool, golf course, ski lift, football pitch and tennis court, sports centre, mini golf, zoo and wildlife park, theme park) and <b>public facilities</b> (cemetery, school, kindergarten, university and college, library, town hall, post office, fire station, theatre, cinema), for example “cemetery in Markt Allhau” or “ski lift along the route”. The map layers dialog sets which of them appear on the map.</p>

<h3 id="h-en-plan">Planning</h3>
<ul>
  <li><b>Activity:</b> the button on the left above the planner shows the selected activity. Tapping it opens the choice: hiking, running, trekking bike, road bike and, where present, custom BRouter profiles.</li>
  <li><b>Map layers</b> and <b>show whole route:</b> the two round buttons on the right above the planner.</li>
  <li><b>Setting points:</b> a waypoint is created by a long press on the map. In “Quick planning” mode (in the settings or under “Route …” in the planner) a short touch is sufficient. A short touch on the calculated route inserts a via point at that position.</li>
  <li><b>Editing points:</b> pressing, holding and dragging moves a point. Tapping a point offers the options remove, “Off-grid” (straight line for pathless sections) and “Back to start”.</li>
  <li><b>Parameters:</b> pace, highest SAC grade and route choice criteria (forest, water, avoiding noise, reaching the destination as fast as possible …). Poorly visible paths otherwise count as T4 to T6 and are thus usually excluded. With “Allow poorly visible paths” they only receive a surcharge. The starting values are defined under Settings → Default planning parameters. Changes in the planner affect the current plan only.</li>
  <li><b>Walking time:</b> based on the BRouter time. Sections harder than T3 are calculated according to DIN 33466 (4 km per hour on the level, 300 m of ascent per hour, 500 m of descent, the smaller value added at half). From T3 on and on poorly visible paths, a surcharge applies, at T6 a factor of 1.5. The pace in the planner scales the result.</li>
  <li><b>Alpine route:</b> when the route uses paths harder than T3, a red notice “Alpine route” appears above the map. Tapping it shows explanations, and the same notice appears again before navigation starts. The same applies to tours with such sections.</li>
    <li><b>Route …:</b> grouped by topic. <i>View:</i> elevation profile, paths and surface (path types and surfaces), directions to the start with another app. <i>Save and share:</i> save route, share plan (plan file with up to 200 waypoints and all settings), share link (with up to 60 waypoints, opened on the website), export GPX. <i>Open:</i> load and re-plan a plan file or GPX file. <i>Edit:</i> reverse direction, no-go areas, show or hide automatic via points. Plus the “Quick planning” switch.</li>
  <li><b>No-go areas:</b> under “Route …” → “No-go areas”, circles and areas can be defined through which the route is not to pass, for example because of a path closure. A new area appears in the centre of the map. The centre point moves the area, for circles the point on the rim or the slider sets the radius. For areas, the vertices can be dragged, a long press on an edge inserts a vertex and a tap on a vertex removes it. No-go areas belong to the planning, are saved with the route and in plan files, and also apply to recalculation during navigation. If a point of the route lies within a no-go area, that area is not taken into account. Off-grid sections are not affected.</li>
  <li><b>Collapse:</b> swiping down or tapping the handle leaves only the key figures. The map gets larger.</li>
  <li><b>Along a waymarked trail:</b> after tapping a hiking or cycle route on the map, “Plan route” leads to a wizard. It asks for the type of tour (whole route, section or loop), the starting point (such as a car park or a stop) and the destination.</li>
</ul>
<p>Saved routes are stored under <b>Tours → Planned routes</b>.</p>

<h3 id="h-en-nav">Navigation</h3>
<p>“Navigate” starts navigation along a planned route, a saved route or a tour. The app announces turns and waypoints, warns when leaving the route and, if desired, calculates a new route from the current location. For tours, the recalculation leads back to the tour.</p>
<p>If the own position is more than 50 m from the route at the start, the app asks how to get there: “Navigate to the start”, “Navigate to the nearest point” (skips the part before it) or “Travel there independently”. With independent travel, navigation starts as soon as the route is reached, for example after driving to the starting point. “Travel with a navigation app” passes the start point to another app. “Change approach mode” opens the dialog again until the route is reached. Until then, the data fields show the values of the approach, and with independent travel the values of the whole tour, greyed out. During an approach or a detour, the route serves only for orientation: sections leading along the route do not count as covered, and waypoints are only announced on the route. After leaving an approach or a detour, a new way to the same destination is calculated after a few seconds. Reaching the route somewhere else continues the navigation from there, except when the way to the start was chosen.</p>
<p>If the own position is up to 200 m from the route, the app first checks silently whether a way leads there. If the only way is a long detour, for example because the position is on a private road, navigation starts without the arrival dialog. If a recalculation yields the same route or only a detour, the current route stays without an announcement. A new calculation then follows only after about 30 m of movement.</p>
<p><b>GPX files</b> can be navigated without re-planning (More → Navigate a GPX file), also in reverse direction. If the file contains turn instructions, for example from an export of the planner, these are announced. Otherwise notices are derived from the shape of the track and are less precise. A GPX file opened with Andromeda-Explorer from another app can either be re-planned in the planner or navigated directly.</p>
<p>During navigation, a place can be visited as a detour (long press → “Navigate there”). A second navigation is then overlaid on the current one. With “Notify when nearby” in the same menu and on search results, a warning tone and voice announcement signal a place as soon as it is closer than 150 m (running 200 m, cycling 300 m). It is marked on the map with a bell. The navigation settings (announcements, warning tone, screen, power saving, map rotation, recalculation) are stored per activity. Navigation continues with the screen switched off.</p>

<h3 id="h-en-rec">Recordings</h3>
<p>The “Record” button on the map starts a recording. It continues in the background and with the screen switched off. The notification shows time and distance. Pausing and stopping use the same button.</p>
<p>The <b>speedometer view</b> displays speed, time, distance and elevation gain in large type. After saving, the key figures of the recording are calculated, and the speed profile can be shown in colour on the map. GPX export, re-planning in the planner and conversion into a TourPack are also available. If desired, every navigation is recorded automatically.</p>

<h3 id="h-en-tours">Tours</h3>
<ul>
  <li><b>Tours:</b> saved TourPacks with description, waypoints and photos.</li>
  <li><b>Planned routes:</b> routes saved in the planner.</li>
  <li><b>Discover:</b> search for tours on the tour host, by name or within a radius of the current location or a place, with filters for type, length and loops. “On the map” shows all tours in the map view as lines. Tapping opens the respective tour, and the notice at the top lists all tours in the view.</li>
  <li>An opened tour can be <b>downloaded</b> and is then available under Tours. From there, navigation or the planner can be opened.</li>
  <li>For extensive lists, <b>folders</b>, a search function and several sort orders are available (menu ⋮).</li>
</ul>
<p>.tourpack, .tourplan and .gpx files can be opened directly from a message or email. TourPacks also via More → Open TourPack file.</p>
<p><b>More → Open link</b> accepts links of the website: a route planner link opens the route with profile, parameters and waypoints in the planner, a link to a tour (…/tourpack/… or tourpack-viewer.html?open=…) opens the tour. Tour links are only accepted from tour hosts that have been added.</p>

<p><b>Check if up to date</b> (More … of an opened tour) re-plans the route of the tour on the path network of the installed offline map and compares both. The check route allows all paths up to T6 and takes no preferences into account. Reported are a different course, closed paths, construction and abandoned paths on the check route, a changed SAC grading and clear differences in length and ascent. The findings appear numbered on the map and in the panel of the tour. Nothing is saved.</p>
<p>The check only covers the agreement with the installed offline map. It reflects the OpenStreetMap data at the time of its download. If this data is outdated, the check says nothing about later changes. Closures, damage or the condition of a path on site are often not recorded in the map data, or only later.</p>
<p>For tours older than one year, the app offers the check before navigating. This notice can be turned off under Settings → Notice for older tours.</p>

<h3 id="h-en-editor">Creating TourPacks</h3>
<p>Under <b>More → Create and edit TourPacks</b>, a plan, a saved route, a recording or a GPX file becomes a TourPack with title, description, difficulty ratings, waypoints and photos. Photos are scaled down and saved without location and camera data.</p>
<p>Recordings and GPX files are re-planned with BRouter so that navigation can announce turn instructions. The region (district, state) can be determined online, which makes the tour findable in the region search. A finished TourPack can be saved, shared as a file or uploaded.</p>

<h3 id="h-en-account">Account and uploading</h3>
<p>Uploading requires an account with the tour host (More → Account, or directly in the upload dialog). An account consists of an assigned name and a secret key. The app stores both. For signing in on another device or on the website, keeping the key separately is advisable.</p>
<p>Tours of new accounts are briefly looked over before publication. Own tours can be replaced or deleted at any time. Another device is connected via a short code (“Connect a device”).</p>

<h3 id="h-en-places">Saved places</h3>
<p>Places from the search, from map symbols or from a long press on the map can be saved, sorted into categories and shared as a GPX file. If desired, they appear as a separate map layer.</p>

<h3 id="h-en-settings">Settings</h3>
<p>Under More → Settings there are, among other things, language, day and night display, location source (GPS only or GPS with Wi-Fi), the colouring of hiking and cycle routes, map symbols, default planning parameters, compass calibration, automatic recording, folders, custom BRouter profiles, custom map segments and tour hosts.</p>
<p><b>Transfer data:</b> “Export data” backs up tours, routes, recordings, places and settings in one file, with the individual parts selectable. “Import data” takes over such a file, for example on a new device. Entries already present are skipped. Offline maps and the account are not included: the maps are downloaded again on the new device, and for the account signing in there with name and key is sufficient.</p>
`;

const LEGAL_DE = `
<h3>Haftung für Touren, Routen und Angaben</h3>
<p>Veröffentlichte Touren stammen überwiegend von den Nutzerinnen und Nutzern selbst und werden nicht inhaltlich geprüft. Für Richtigkeit, Vollständigkeit und Aktualität der Angaben besteht daher keine Gewähr. Wege können sich verändern, gesperrt werden, verfallen oder neu beschildert sein.</p>
<p>Berechnete Routen beruhen auf den Daten von OpenStreetMap. Ob ein Weg tatsächlich begehbar oder befahrbar, rechtlich zulässig oder für die jeweilige Fortbewegungsart freigegeben ist, kann die App nicht prüfen. Angaben zu Schwierigkeit, Dauer, Höhenmetern und Wegbeschaffenheit sind Schätzungen und keine Gefahreneinschätzung.</p>
<p><b>Eigenverantwortung:</b> Die Nutzung erfolgt auf eigene Verantwortung. Wetter, Ausrüstung und Wegzustand sind vor Ort zu prüfen. Eine Tour ist abzubrechen, wenn die Bedingungen es erfordern. Die Navigation ersetzt nicht den Blick auf Weg und Beschilderung.</p>

<h3>Fehler und rechtswidrige Inhalte melden</h3>
<p>Auffälligkeiten an einer Tour (gesperrter Weg, unpassender Schwierigkeitsgrad, falsche Angaben) und Hinweise auf Urheberrechtsverletzungen oder sonstige rechtswidrige Inhalte bitte per E-Mail an <a href="mailto:${MAIL}">${MAIL}</a>. Hilfreich sind der Name der Tour, die betroffene Stelle und eine kurze Beschreibung. Bei Urheberrechtsverletzungen zusätzlich, welche Rechte am Werk bestehen. Ausreichend konkrete Meldungen werden zeitnah geprüft. Rechtswidrige Inhalte werden entfernt.</p>

<h3>Urheberrecht und Lizenzen</h3>
<p>Die App ist freie Software unter der <b>GNU General Public License Version 3 (GPLv3)</b>. Der Quellcode ist öffentlich: <a href="${SOURCE}" target="_blank" rel="noopener">GitHub</a>.</p>
<p>Ein veröffentlichtes TourPack steht als Ganzes (Route, Beschreibung, Wegpunkte, Bilder) unter der Lizenz <b>Creative Commons Namensnennung, Weitergabe unter gleichen Bedingungen 4.0 (CC BY-SA 4.0)</b>. Es darf frei verwendet, verändert und weitergegeben werden, auch kommerziell, mit Nennung der Quelle und unter derselben Lizenz. Mit dem Hochladen wird bestätigt, dass alle Inhalte selbst erstellt wurden. Inhalte Dritter dürfen nicht hochgeladen werden.</p>

<h3>Datenschutz</h3>
<p><b>Auf dem Gerät:</b> Standort, Aufnahmen, Routen, gespeicherte Orte, TourPacks und Einstellungen werden nur auf dem Handy gespeichert und verarbeitet. Der Standort wird nicht an einen Server übertragen. Es gibt keine Werbung, kein Tracking und keine Analyse.</p>
<p><b>Verbindungen ins Internet</b> stellt die App nur für folgende Zwecke her:</p>
<ul>
  <li>Kartenkatalog und Download der Offline-Karten von andromeda-explorer.com,</li>
  <li>Touren entdecken, ansehen, herunterladen und hochladen beim eingestellten Tourhoster (standardmäßig andromeda-explorer.com),</li>
  <li>Online-Suche und Ermittlung der Region einer Tour, nur auf ausdrücklichen Tipp. Die Anfrage geht über andromeda-explorer.com an OpenStreetMap (Nominatim),</li>
  <li>„Anfahrt zum Start“ und „Auf der Website ansehen“ übergeben den Ort bzw. die Adresse an eine andere App oder den Browser.</li>
</ul>
<p>Dabei erfahren die Dienste technisch bedingt die IP-Adresse des Geräts und die angefragten Inhalte (Kartenpaket, Suchbegriff, Tour). Weitere Kennungen überträgt die App nicht.</p>
<p><b>Konto:</b> Ein Konto besteht nur aus einem vergebenen Namen und einem geheimen Schlüssel. Es werden keine E-Mail-Adresse, kein Klarname und kein Passwort abgefragt. Gespeichert werden der Name, eine nicht umkehrbare Prüfsumme des Schlüssels, die hochgeladenen Touren samt früheren Fassungen sowie je angemeldetem Gerät eine grobe Bezeichnung und die Zeitpunkte von Anmeldung und letzter Nutzung. Ein Konto lässt sich jederzeit unter Mehr → Konto löschen. Die Touren werden dabei entfernt und nach 30 Tagen endgültig gelöscht. Konten ohne hochgeladene Tour werden nach 90 Tagen ohne Nutzung gelöscht.</p>
<p><b>Berechtigungen:</b> Standort (Karte, Planen, Navigation, Aufnahmen) und Benachrichtigungen (laufende Navigation, Aufnahme, Downloads). Dateien wie GPX, TourPacks oder Profile öffnet und speichert die App nur über die Dateiauswahl des Systems.</p>

<h3>Daten und Software</h3>
<ul>
  <li>Kartendaten © OpenStreetMap-Mitwirkende, Open Database License (ODbL), Auszüge von Geofabrik</li>
  <li>Grundkarte: Protomaps (Kartenschema und Stil), gebaut mit Planetiler</li>
  <li>Höhendaten: © Mapterhorn und deren Quellen</li>
  <li>Übersichtskarte: Natural Earth (gemeinfrei)</li>
  <li>Routenberechnung: BRouter (MIT-Lizenz)</li>
  <li>Kartenanzeige: MapLibre GL JS (BSD-3-Clause)</li>
  <li>App-Rahmen: Capacitor (MIT-Lizenz)</li>
</ul>

<h3>Impressum</h3>
<p>Das Impressum steht auf der Website: <a href="${SITE}/impressum.html" target="_blank" rel="noopener">andromeda-explorer.com/impressum.html</a>. Kontakt: <a href="mailto:${MAIL}">${MAIL}</a></p>
`;

const LEGAL_EN = `
<h3>Liability for tours, routes and information</h3>
<p>Published tours are mostly contributed by users and are not checked for content. There is therefore no guarantee that the information is correct, complete and up to date. Paths can change, be closed, fall into disrepair or be signposted differently.</p>
<p>Calculated routes are based on OpenStreetMap data. The app cannot check whether a path is actually passable, legally permitted or open to the respective mode of travel. Information on difficulty, duration, elevation gain and path condition is an estimate, not a risk assessment.</p>
<p><b>Own responsibility:</b> use is at own risk. Check weather, equipment and path conditions on site and abandon a tour if conditions require it. Navigation does not replace watching the path and the signposts.</p>

<h3>Reporting errors and unlawful content</h3>
<p>Please report problems with a tour (closed path, unsuitable difficulty, wrong information) and notices of copyright infringement or other unlawful content by email to <a href="mailto:${MAIL}">${MAIL}</a>. Helpful are the name of the tour, the affected spot and a short description. For copyright infringements also which rights exist in the work. Sufficiently specific reports are reviewed promptly. Unlawful content is removed.</p>

<h3>Copyright and licences</h3>
<p>The app is free software under the <b>GNU General Public License version 3 (GPLv3)</b>. The source code is public: <a href="${SOURCE}" target="_blank" rel="noopener">GitHub</a>.</p>
<p>A published TourPack as a whole (route, description, waypoints, images) is licensed under <b>Creative Commons Attribution-ShareAlike 4.0 (CC BY-SA 4.0)</b>. It may be used, changed and shared freely, also commercially, with attribution and under the same licence. Uploading confirms that all content was created by the uploader. Third-party content must not be uploaded.</p>

<h3>Privacy</h3>
<p><b>On the device:</b> location, recordings, routes, saved places, TourPacks and settings are stored and processed only on the phone. The location is not sent to any server. There are no ads, no tracking and no analytics.</p>
<p><b>Internet connections</b> are made only for these purposes:</p>
<ul>
  <li>the map catalogue and downloading offline maps from andromeda-explorer.com,</li>
  <li>discovering, viewing, downloading and uploading tours with the selected tour host (andromeda-explorer.com by default),</li>
  <li>online search and determining the region of a tour, only when explicitly tapped. The request goes via andromeda-explorer.com to OpenStreetMap (Nominatim),</li>
  <li>“Directions to the start” and “View on the website” pass the place or address to another app or the browser.</li>
</ul>
<p>In doing so, the services technically receive the device's IP address and the requested content (map package, search term, tour). The app does not send any other identifiers.</p>
<p><b>Account:</b> an account consists only of an assigned name and a secret key. No email address, real name or password is requested. Stored are the name, a non-reversible checksum of the key, the uploaded tours including earlier versions, and for each signed-in device a rough description and the times of sign-in and last use. An account can be deleted at any time under More → Account. Its tours are removed and permanently deleted after 30 days. Accounts without an uploaded tour are deleted after 90 days without use.</p>
<p><b>Permissions:</b> location (map, planning, navigation, recordings) and notifications (running navigation, recording, downloads). Files such as GPX, TourPacks or profiles are opened and saved only through the system file picker.</p>

<h3>Data and software</h3>
<ul>
  <li>Map data © OpenStreetMap contributors, Open Database License (ODbL), extracts from Geofabrik</li>
  <li>Base map: Protomaps (schema and style), built with Planetiler</li>
  <li>Elevation data: © Mapterhorn and its sources</li>
  <li>Overview map: Natural Earth (public domain)</li>
  <li>Route calculation: BRouter (MIT licence)</li>
  <li>Map display: MapLibre GL JS (BSD-3-Clause)</li>
  <li>App framework: Capacitor (MIT licence)</li>
</ul>

<h3>Imprint</h3>
<p>The imprint is on the website: <a href="${SITE}/impressum.html" target="_blank" rel="noopener">andromeda-explorer.com/impressum.html</a>. Contact: <a href="mailto:${MAIL}">${MAIL}</a></p>
`;

function fill(id, de, en) {
  const el = document.getElementById(id);
  if (!el || el.dataset.filled) return;
  el.innerHTML = `<div data-lang-block="de" data-no-i18n>${de}</div><div data-lang-block="en" data-no-i18n>${en}</div>`;
  el.dataset.filled = "1";
  // Inhaltsverzeichnis: innerhalb der Seite springen
  el.addEventListener("click", ev => {
    const a = ev.target.closest(".help-toc a");
    if (!a) return;
    ev.preventDefault();
    const t = el.querySelector(a.getAttribute("href"));
    if (t) t.scrollIntoView({ behavior: "smooth", block: "start" });
  });
}

export function onHelpShown() { fill("helpBody", HELP_DE, HELP_EN); }
export function onLegalShown() { fill("legalBody", LEGAL_DE, LEGAL_EN); }
