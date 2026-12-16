/**
 * Typical body length (bill tip to tail tip) in centimetres, by scientific name.
 * The family site uses it to draw the birds on the branch at believable sizes
 * relative to each other: a gull larger than a crow, a crow larger than a robin.
 *
 * Figures are mid-range field-guide values, good to a centimetre or two — what
 * matters here is the order and rough proportion, not precision. Add or correct
 * a species in data/body-lengths.json ({"Scientific name": 23}); that file wins.
 * @module collector/body-lengths
 */

/** @type {Record<string, number>} */
export const BODY_LENGTH_CM = {
  // hummingbirds, swifts, nightjars
  'Selasphorus rufus': 9, 'Calypte anna': 10, 'Archilochus colubris': 8.5, 'Chaetura vauxi': 11, 'Chaetura pelagica': 13,
  'Cypseloides niger': 18, 'Chordeiles minor': 24,
  // kinglets, wrens, creepers, nuthatches, chickadees, bushtit
  'Regulus satrapa': 9.5, 'Regulus calendula': 10, 'Corthylio calendula': 10, 'Troglodytes pacificus': 10, 'Troglodytes aedon': 12,
  'Thryomanes bewickii': 13, 'Cistothorus palustris': 12, 'Thryothorus ludovicianus': 13, 'Certhia americana': 13,
  'Sitta pygmaea': 10, 'Sitta canadensis': 11, 'Sitta carolinensis': 14, 'Psaltriparus minimus': 11,
  'Poecile rufescens': 12, 'Poecile gambeli': 13, 'Poecile atricapillus': 13.5, 'Poecile carolinensis': 12, 'Baeolophus bicolor': 16,
  // warblers, vireos
  'Cardellina pusilla': 11.5, 'Leiothlypis celata': 12.5, 'Setophaga townsendi': 12.5, 'Setophaga petechia': 12.5,
  'Setophaga ruticilla': 13, 'Setophaga nigrescens': 13, 'Setophaga coronata': 14, 'Geothlypis trichas': 12.5, 'Geothlypis tolmiei': 13,
  'Vireo huttoni': 12, 'Vireo gilvus': 13, 'Vireo cassinii': 14, 'Vireo olivaceus': 15,
  // finches, sparrows, buntings
  'Spinus tristis': 12.5, 'Spinus pinus': 12.5, 'Acanthis flammea': 13, 'Haemorhous mexicanus': 14, 'Haemorhous purpureus': 15,
  'Haemorhous cassinii': 16, 'Loxia curvirostra': 16, 'Coccothraustes vespertinus': 18, 'Pinicola enucleator': 22,
  'Passerculus sandwichensis': 13, 'Spizella passerina': 13.5, 'Spizelloides arborea': 14, 'Melospiza lincolnii': 14,
  'Melospiza melodia': 15, 'Junco hyemalis': 15, 'Passer domesticus': 16, 'Zonotrichia leucophrys': 16.5,
  'Zonotrichia atricapilla': 17, 'Zonotrichia albicollis': 17, 'Passerella iliaca': 17, 'Pipilo maculatus': 19,
  'Pipilo erythrophthalmus': 19, 'Passerina amoena': 14, 'Cardinalis cardinalis': 22,
  // flycatchers, swallows, waxwings, bluebirds, thrushes
  'Empidonax hammondii': 14, 'Empidonax traillii': 14.5, 'Empidonax difficilis': 15, 'Contopus sordidulus': 16, 'Contopus cooperi': 19,
  'Sayornis nigricans': 16, 'Sayornis phoebe': 16, 'Sayornis saya': 19, 'Tyrannus verticalis': 22,
  'Tachycineta thalassina': 13, 'Tachycineta bicolor': 13.5, 'Stelgidopteryx serripennis': 13, 'Petrochelidon pyrrhonota': 13,
  'Hirundo rustica': 17, 'Progne subis': 20, 'Bombycilla cedrorum': 16, 'Bombycilla garrulus': 20,
  'Sialia mexicana': 17, 'Sialia currucoides': 17, 'Sialia sialis': 18, 'Catharus guttatus': 16.5, 'Catharus ustulatus': 17,
  'Myadestes townsendi': 21, 'Ixoreus naevius': 23, 'Turdus migratorius': 25, 'Anthus rubescens': 16, 'Cinclus mexicanus': 18,
  'Dumetella carolinensis': 22, 'Mimus polyglottos': 24, 'Toxostoma rufum': 27, 'Lanius borealis': 25,
  // tanagers, grosbeaks, blackbirds, starling
  'Piranga ludoviciana': 18, 'Pheucticus melanocephalus': 18, 'Pheucticus ludovicianus': 19, 'Molothrus ater': 19,
  'Icterus bullockii': 19, 'Icterus galbula': 19, 'Agelaius phoeniceus': 20, 'Sturnus vulgaris': 21,
  'Euphagus cyanocephalus': 23, 'Sturnella neglecta': 23, 'Quiscalus quiscula': 30,
  // woodpeckers, kingfisher
  'Dryobates pubescens': 16, 'Sphyrapicus ruber': 21, 'Picoides dorsalis': 22, 'Dryobates villosus': 23,
  'Melanerpes carolinus': 24, 'Colaptes auratus': 31, 'Megaceryle alcyon': 32, 'Dryocopus pileatus': 45,
  // jays, crows
  'Cyanocitta cristata': 28, 'Aphelocoma californica': 29, 'Perisoreus canadensis': 29, 'Nucifraga columbiana': 29,
  'Cyanocitta stelleri': 31, 'Corvus brachyrhynchos': 45, 'Corvus caurinus': 43, 'Pica hudsonia': 52, 'Corvus corax': 62,
  // doves, gamebirds
  'Zenaida macroura': 30, 'Streptopelia decaocto': 31, 'Columba livia': 33, 'Patagioenas fasciata': 37,
  'Callipepla californica': 25, 'Bonasa umbellus': 45, 'Dendragapus fuliginosus': 45, 'Phasianus colchicus': 75, 'Meleagris gallopavo': 110,
  // owls, hawks, falcons, eagles, vultures
  'Glaucidium gnoma': 17, 'Aegolius acadicus': 20, 'Megascops kennicottii': 22, 'Asio otus': 37, 'Tyto alba': 37,
  'Strix varia': 48, 'Bubo virginianus': 55, 'Falco sparverius': 25, 'Falco columbarius': 28, 'Falco peregrinus': 45,
  'Accipiter striatus': 29, 'Accipiter cooperii': 42, 'Accipiter gentilis': 58, 'Astur cooperii': 42, 'Astur atricapillus': 58,
  'Circus hudsonius': 48, 'Buteo jamaicensis': 55, 'Pandion haliaetus': 58, 'Cathartes aura': 70, 'Haliaeetus leucocephalus': 85,
  // shorebirds, rails, gulls, terns
  'Calidris minutilla': 14, 'Actitis macularius': 19, 'Calidris alpina': 20, 'Porzana carolina': 22, 'Charadrius vociferus': 25,
  'Gallinago delicata': 27, 'Tringa melanoleuca': 33, 'Fulica americana': 38, 'Haematopus bachmani': 44,
  'Chroicocephalus philadelphia': 33, 'Larus canus': 43, 'Larus brachyrhynchus': 43, 'Larus delawarensis': 48,
  'Hydroprogne caspia': 53, 'Larus californicus': 54, 'Larus argentatus': 61, 'Larus smithsonianus': 61,
  'Larus occidentalis': 62, 'Larus glaucescens': 64,
  // ducks, geese, swans, grebes, loons, cormorants, herons, cranes
  'Podilymbus podiceps': 33, 'Anas crecca': 35, 'Bucephala albeola': 36, 'Aythya affinis': 42, 'Aythya collaris': 43,
  'Lophodytes cucullatus': 45, 'Bucephala clangula': 46, 'Mareca penelope': 48, 'Spatula clypeata': 48, 'Aix sponsa': 50,
  'Mareca americana': 51, 'Mareca strepera': 51, 'Anas platyrhynchos': 58, 'Anas acuta': 60, 'Mergus merganser': 64,
  'Branta hutchinsii': 64, 'Anser albifrons': 72, 'Anser caerulescens': 74, 'Branta canadensis': 100,
  'Cygnus columbianus': 132, 'Cygnus buccinator': 150, 'Gavia stellata': 63, 'Gavia immer': 80,
  'Urile pelagicus': 68, 'Nannopterum auritum': 81, 'Phalacrocorax auritus': 81,
  'Butorides virescens': 44, 'Nycticorax nycticorax': 62, 'Ardea alba': 99, 'Ardea herodias': 117, 'Antigone canadensis': 105,
};

/**
 * @param {Record<string, unknown>} [overrides] data/body-lengths.json
 * @returns {(sciName: string) => number | null}
 */
export function bodyLengthLookup(overrides = {}) {
  return (sciName) => {
    const own = Number(overrides[sciName]);
    if (own > 0) return own;
    return BODY_LENGTH_CM[sciName] ?? null;
  };
}
