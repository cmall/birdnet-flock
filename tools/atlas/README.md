# The bird atlas

`build.py` makes `src/collector/atlas/` (one small image per bird, and `birds.json`) and
`site/map-land.json`. The results are in the repository, so this only needs running to cover
another part of the Americas or to take newer data.

```bash
pip install onnxruntime numpy pillow scipy
scp my-pi:BirdNET-Pi/model/labels.txt .
python3 build.py --labels labels.txt                       # southern British Columbia
python3 build.py --labels labels.txt --box 40,45,-80,-70   # south,north,west,east
```

It downloads about 130 MB into `cache/` the first time and takes about ten minutes. If it is
interrupted, run it again and it carries on.

## Where it comes from

| What | Source | Terms |
| --- | --- | --- |
| Where each bird is, week by week | [BirdNET Geomodel](https://github.com/birdnet-team/geomodel) V4.1 | Apache 2.0 |
| Coastlines, lakes and regions | [Natural Earth](https://www.naturalearthdata.com) | Public domain |
| Weight and food | [EltonTraits 1.0](https://doi.org/10.6084/m9.figshare.3559887.v1) (Wilman et al. 2014) | CC0 |
| Changes in numbers since 1970 | [North American Breeding Bird Survey, data-version 2025](https://open.canada.ca/data/en/dataset/08c318bf-32c0-47ab-bd9e-b0f624f9d50c) (Environment and Climate Change Canada) | Open Government Licence – Canada |
| French names, world status, eBird codes | [Wikidata](https://www.wikidata.org) | CC0 |

## Reading the maps

A score says how often a species is met at a place and time, not how many there are, and the
model is generous where few people report birds. It was made to filter sound detections, not
for research. The maps show where birds are likely to be; they do not show routes.

Population changes use British Columbia where the survey calls the estimate at least
moderately reliable, otherwise Canada, otherwise the whole survey, and are left out when the
direction is uncertain. Species that have been split since the trait table was made take its
diet but not its weight.
