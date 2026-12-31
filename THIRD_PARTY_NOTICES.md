# Notices de tierce partie

Ce projet réutilise la sémantique, les expressions régulières et des cas de
test du projet **Obsidian Tasks** pour son mécanisme de requêtes de tâches
(`core/tasks/`, blocs ` ```tasks `, `PLAN/tasks.md`). Aucun code source
TypeScript n'est inclus dans les binaires : la correspondance de comportement
(extraction des signifiants, registre de statuts, barème d'urgence, ordres de
tri et de groupement par défaut, sémantique des filtres) a été réimplémentée
en Rust en s'appuyant sur le code publié comme référence d'implémentation,
et des scénarios de test en sont dérivés.

Les notices de licence et d'attribution originales sont reproduites ci-dessous
conformément à la licence MIT d'Obsidian Tasks.

---

Obsidian Tasks — https://github.com/obsidian-tasks-group/obsidian-tasks

Copyright 2021 Clare Macrae, Ilyas Landikov, Martin Schenck

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

## Icônes Lucide

La barre de formatage et l’apparence des fichiers utilisent les icônes SVG de [`lucide-static`](https://lucide.dev) 1.98.0, intégrées au bundle sans chargement réseau. Licence ISC ; les icônes dérivées de Feather restent sous licence MIT.

```text
ISC License

Copyright (c) 2026 Lucide Icons and Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

---

The following Lucide icons are derived from the Feather project:

airplay, alert-circle, alert-octagon, alert-triangle, aperture, arrow-down-circle, arrow-down-left, arrow-down-right, arrow-down, arrow-left-circle, arrow-left, arrow-right-circle, arrow-right, arrow-up-circle, arrow-up-left, arrow-up-right, arrow-up, at-sign, calendar, cast, check, chevron-down, chevron-left, chevron-right, chevron-up, chevrons-down, chevrons-left, chevrons-right, chevrons-up, circle, clipboard, clock, code, columns, command, compass, corner-down-left, corner-down-right, corner-left-down, corner-left-up, corner-right-down, corner-right-up, corner-up-left, corner-up-right, crosshair, database, divide-circle, divide-square, dollar-sign, download, external-link, feather, frown, hash, headphones, help-circle, info, italic, key, layout, life-buoy, link-2, link, loader, lock, log-in, log-out, maximize, meh, minimize, minimize-2, minus-circle, minus-square, minus, monitor, moon, more-horizontal, more-vertical, move, music, navigation-2, navigation, octagon, pause-circle, percent, plus-circle, plus-square, plus, power, radio, rss, search, server, share, shopping-bag, sidebar, smartphone, smile, square, table-2, tablet, target, terminal, trash-2, trash, triangle, tv, type, upload, x-circle, x-octagon, x-square, x, zoom-in, zoom-out

The MIT License (MIT) (for the icons listed above)

Copyright (c) 2013-present Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Éditeurs de diagrammes locaux

Logiciels et police sous **MIT** (les conditions du texte MIT ci-dessus
s'appliquent à chacune des notices suivantes) :

- [Excalidraw](https://github.com/excalidraw/excalidraw/blob/v0.18.1/LICENSE)
  `@excalidraw/excalidraw` 0.18.1 — Copyright (c) 2020 Excalidraw.
- [React et React DOM](https://github.com/facebook/react/blob/v18.3.1/LICENSE)
  18.3.1 — Copyright (c) Facebook, Inc. and its affiliates.
- [Comic Shanns](https://github.com/shannpersand/comic-shanns) —
  Copyright (c) 2018 Shannon Miwa; Copyright (c) 2023 Jesus Gonzalez;
  Copyright (c) 2023 Rodrigo Batista de Moraes; Copyright (c) 2024 Fini Jastrow;
  Copyright (c) 2024 Kyle Beechly (notice dans la police distribuée par le SDK).

Polices **SIL Open Font License 1.1**, distribuées sous la forme WOFF2 du
paquet Excalidraw :

- Assistant — Copyright 2020 The Assistant Project Authors
  (https://github.com/hafontia/Assistant); Copyright 2010 The Source Sans Pro
  Authors (https://github.com/adobe-fonts/source-sans-pro), Reserved Font Name "Source".
- Cascadia Code — Copyright (c) 2019 Microsoft Corporation
  ([licence du projet](https://github.com/microsoft/cascadia-code/blob/main/LICENSE)).
- Excalifont — Copyright (c) 2024 by Excalidraw
  ([licence](https://plus.excalidraw.com/excalifont)).
- Lilita One — Copyright (c) 2011 Juan Montoreano, Reserved Font Name "Lilita One".
- Nunito — Copyright 2014 The Nunito Project Authors (https://github.com/googlefonts/nunito).
- Virgil — Copyright (c) 2011 by Your Own Font Foundry.
- Xiaolai — Copyright (c) 2020 LXGW
  ([licence du projet](https://github.com/lxgw/LxgwWenKai)).

La police historique Liberation Sans 1.05 du paquet n'est pas redistribuée.

## Aperçu et indexation PDF locaux

- [PDF.js](https://github.com/mozilla/pdf.js), `pdfjs-dist` 5.7.284 — Mozilla et contributeurs, Apache License 2.0. La licence du paquet et les notices de ses ressources locales sont distribuées sous `pdfjs-assets/`.
- [lopdf](https://crates.io/crates/lopdf) 0.48.0 — Copyright (c) 2016 Junfeng Liu, MIT (conditions du texte MIT ci-dessus).

## Correcteur orthographique local

- [nspell](https://github.com/wooorm/nspell) 2.1.5 — Copyright (c) 2016
  Titus Wormer. [is-buffer](https://github.com/feross/is-buffer) 2.0.5 —
  Copyright (c) Feross Aboukhadijeh. Tous deux sous MIT (texte ci-dessus).
- Français : `dictionary-fr` 3.0.0, dictionnaire Hunspell « Classique »
  v7.5 de [Grammalecte](https://grammalecte.net/), Olivier R. et contributeurs,
  [MPL 2.0](https://www.mozilla.org/MPL/2.0/).
  [Archive source exacte et notice d'origine](https://registry.npmjs.org/dictionary-fr/-/dictionary-fr-3.0.0.tgz)
  (`index.aff`, `index.dic`, `license`). Les fichiers couverts par la MPL sont
  aussi livrés sous leur forme source dans `assets/` (noms avec empreinte),
  sans modification du contenu fourni par le paquet.
- Anglais (États-Unis) : `dictionary-en` 4.0.0, dictionnaire Hunspell
  en_US 2020.12.07, issu de [SCOWL](https://wordlist.aspell.net/),
  normalisé par `wooorm/dictionaries`. Paquet déclaré `(MIT AND BSD)` ;
  les notices applicables de SCOWL et d'Ispell suivent.
  [Archive exacte et notice d'origine complète](https://registry.npmjs.org/dictionary-en/-/dictionary-en-4.0.0.tgz)
  (`index.aff`, `index.dic`, `license`). Les deux fichiers Hunspell sont
  livrés sans modification du contenu fourni par le paquet.

### SCOWL / English Hunspell — copyright and permission notices

The collective work is Copyright 2000-2018 by Kevin Atkinson as well
as any of the copyrights mentioned below:

    Copyright 2000-2018 by Kevin Atkinson

    Permission to use, copy, modify, distribute and sell these word
    lists, the associated scripts, the output created from the scripts,
    and its documentation for any purpose is hereby granted without fee,
    provided that the above copyright notice appears in all copies and
    that both that copyright notice and this permission notice appear in
    supporting documentation. Kevin Atkinson makes no representations
    about the suitability of this array for any purpose. It is provided
    "as is" without express or implied warranty.

The English dictionaries come from SCOWL, which credits Alan Beale (12Dicts,
Supplement and ENABLE), Grady Ward (Moby Words), Brian Kelk (UK English Wordlist
with Frequency Classification), and the [Unofficial Jargon File Word Lists].
The ENABLE word list is in the public domain, courtesy of its authors and
maintainer M\Cooper. The source includes accent information from the
UK Advanced Cryptics Dictionary (UKACD):

    Copyright (c) J Ross Beresford 1993-1999. All Rights Reserved.

    The following restriction is placed on the use of this publication:
    if The UK Advanced Cryptics Dictionary is used in a software package
    or redistributed in any form, the copyright notice must be
    prominently displayed and the text of this document must be included
    verbatim.

    There are no other restrictions: I would like to see the list
    distributed as widely as possible.

[Unofficial Jargon File Word Lists]: https://wordlist.aspell.net/

The WordNet database, which was used in the creation of the
Inflections database, is under the following copyright:

    This software and database is being provided to you, the LICENSEE,
    by Princeton University under the following license. By obtaining,
    using and/or copying this software and database, you agree that you
    have read, understood, and will comply with these terms and
    conditions.:

    Permission to use, copy, modify and distribute this software and
    database and its documentation for any purpose and without fee or
    royalty is hereby granted, provided that you agree to comply with
    the following copyright notice and statements, including the
    disclaimer, and that the same appear on ALL copies of the software,
    database and documentation, including modifications that you make
    for internal use or for distribution.

    WordNet 1.6 Copyright 1997 by Princeton University. All rights
    reserved.

    THIS SOFTWARE AND DATABASE IS PROVIDED "AS IS" AND PRINCETON
    UNIVERSITY MAKES NO REPRESENTATIONS OR WARRANTIES, EXPRESS OR
    IMPLIED. BY WAY OF EXAMPLE, BUT NOT LIMITATION, PRINCETON
    UNIVERSITY MAKES NO REPRESENTATIONS OR WARRANTIES OF MERCHANT-
    ABILITY OR FITNESS FOR ANY PARTICULAR PURPOSE OR THAT THE USE OF THE
    LICENSED SOFTWARE, DATABASE OR DOCUMENTATION WILL NOT INFRINGE ANY
    THIRD PARTY PATENTS, COPYRIGHTS, TRADEMARKS OR OTHER RIGHTS.

    The name of Princeton University or Princeton may not be used in
    advertising or publicity pertaining to distribution of the software
    and/or database. Title to copyright in this software, database and
    any associated documentation shall at all times remain with
    Princeton University and LICENSEE agrees to preserve same.

VarCon:

    Copyright 2000-2016 by Kevin Atkinson

    Permission to use, copy, modify, distribute and sell this array,
    the associated software, and its documentation for any purpose is hereby
    granted without fee, provided that the above copyright notice appears in
    all copies and that both that copyright notice and this permission
    notice appear in supporting documentation. Kevin Atkinson makes no
    representations about the suitability of this array for any purpose.
    It is provided "as is" without express or implied warranty.

    Copyright 2016 by Benjamin Titze

    Permission to use, copy, modify, distribute and sell this array,
    the associated software, and its documentation for any purpose is hereby
    granted without fee, provided that the above copyright notice appears in
    all copies and that both that copyright notice and this permission
    notice appear in supporting documentation. Kevin Atkinson makes no
    representations about the suitability of this array for any purpose.
    It is provided "as is" without express or implied warranty.

Ispell (part of SCOWL; the Hunspell affix file is based on a modified
version of Ispell’s `english.aff`):

    Copyright 1993, Geoff Kuenning, Granada Hills, CA
    All rights reserved.

    Redistribution and use in source and binary forms, with or without
    modification, are permitted provided that the following conditions
    are met:

    1. Redistributions of source code must retain the above copyright
       notice, this list of conditions and the following disclaimer.
    2. Redistributions in binary form must reproduce the above copyright
       notice, this list of conditions and the following disclaimer in the
       documentation and/or other materials provided with the distribution.
    3. All modifications to the source code must be clearly marked as
       such. Binary redistributions based on modified source code must be
       clearly marked as modified versions in the documentation
       and/or other materials provided with the distribution.
    (clause 4 removed with permission from Geoff Kuenning)
    5. The name of Geoff Kuenning may not be used to endorse or promote
       products derived from this software without specific prior
       written permission.

    THIS SOFTWARE IS PROVIDED BY GEOFF KUENNING AND CONTRIBUTORS ``AS IS'' AND
    ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
    IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
    ARE DISCLAIMED. IN NO EVENT SHALL GEOFF KUENNING OR CONTRIBUTORS BE LIABLE
    FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
    DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS
    OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
    HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT
    LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY
    OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF
    SUCH DAMAGE.

## Licence draw.io

L’éditeur `.drawio` embarque **draw.io v33.0.9**, commit
[`cdf72adce764bcc945fab900b1213df3013418ec`](https://github.com/jgraph/drawio/tree/cdf72adce764bcc945fab900b1213df3013418ec),
copyright draw.io Ltd et draw.io AG, sous **Apache-2.0** pour le code source.
Les licences, conditions distinctes des icônes et stencils (dont la restriction
Atlassian) et notices des dépendances sont livrées sous `/drawio/v33.0.9/`.
Voir aussi `scripts/drawio-frame/THIRD-PARTY.txt`. LGO Sidian n’est ni affiliée
à draw.io ni approuvée par draw.io.

### SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007

PREAMBLE

The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS

"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS

Permission is hereby granted, free of charge, to any person obtaining a
copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1. Neither the Font Software nor any of its individual components,
   in Original or Modified Versions, may be sold by itself.
2. Original or Modified Versions of the Font Software may be bundled,
   redistributed and/or sold with any software, provided that each copy
   contains the above copyright notice and this license. These can be
   included either as stand-alone text files, human-readable headers or
   in the appropriate machine-readable metadata fields within text or
   binary files as long as those fields can be easily viewed by the user.
3. No Modified Version of the Font Software may use the Reserved Font
   Name(s) unless explicit written permission is granted by the corresponding
   Copyright Holder. This restriction only applies to the primary font name as
   presented to the users.
4. The name(s) of the Copyright Holder(s) or the Author(s) of the Font
   Software shall not be used to promote, endorse or advertise any
   Modified Version, except to acknowledge the contribution(s) of the
   Copyright Holder(s) and the Author(s) or with their explicit written
   permission.
5. The Font Software, modified or unmodified, in part or in whole,
   must be distributed entirely under this license, and must not be
   distributed under any other license. The requirement for fonts to
   remain under this license does not apply to any document created
   using the Font Software.

TERMINATION

This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER

THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
