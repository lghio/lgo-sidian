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
