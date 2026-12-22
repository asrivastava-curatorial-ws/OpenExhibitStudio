# Visitor passports

The **Passport** workspace (Live group) lets visitors collect stamps at exhibit stations, earn
badges and points, and take a page of their visit home — without any personal data: a passport
is a short code with a made-up nickname. Passports are kept by the exhibit computer that leads
the exhibit (in its data folder), so every station of the exhibit shares them.

## Carriers

*How visitors carry passports* (any mix):

| Carrier | Checking in |
|---|---|
| Printed cards with a QR code | the station's camera reads the card; issue and print cards under **Visitors** |
| NFC / RFID cards or wristbands | a reader at the station types the card's number (keyboard-wedge readers); *Any card works* makes new numbers into passports |
| Phones | the passport page keeps the passport on the phone; stations show a QR code that stamps it |

Phones reach the exhibit at the address set under *Where phones reach this exhibit*; station QR
codes are signed, so a code made up by hand does not stamp.

## Stations, badges and points

**Stations** are the places that stamp (a name and its stamp: an emoji or a letter). A
**check-in station** layer on a scene (*Put a check-in station layer on the current scene*)
reads cards with a camera or a reader, shows the stamp, a welcome with the nickname, the progress
and any new badge; it can also show a QR code for phones.

**Badges** are earned with stamps (a set of stations), a number of stations, points or a data
field (*Earned with*). Rules give **points** and keep data: the action *Passport* can *Add
points*, *Keep a value*, *Keep the best value*, *Add to a value (or a list)*, *Keep a photo* (a booth
photo's address) or *Award a badge*, for the passport checked in last. Rules can also start when a passport checks in at a station or earns a
badge, and use the variables `passport.code`, `passport.nick`, `passport.points`,
`passport.stamps`, `passport.badges`, `passport.newBadge`, `passport.first`, `passport.station`
and `passport.time`.

## Take-home page and leaderboard

The take-home page (at `/p/<code>`, from the QR code on a card) shows the stamps, badges, points
and, if chosen, photos exhibits kept (*Show photos exhibits kept*). A passport layer in
*Leaderboard* mode shows the best nicknames (no codes).

**Visitors** lists passports with their stamps, badges and points, and counts check-ins per
station; **Issue cards…** makes printable A4 sheets of QR cards, **Print station posters
(phones)…** the posters for phone check-in, **Export CSV** a spreadsheet; *Clear visits* and
*Delete all* start afresh.

Example **28 Science passport** has three kiosks — Space (with a quiz), Energy (with a camera
station) and Life (with the leaderboard).
