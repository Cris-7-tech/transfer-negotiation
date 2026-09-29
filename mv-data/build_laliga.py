# -*- coding: utf-8 -*-
"""Build laliga.json from scraped Transfermarkt squad rows (2025/26, saison_id=2025)."""
import json, io, os

POS = {
    "Goalkeeper": "门将", "Centre-Back": "中后卫", "Left-Back": "左后卫",
    "Right-Back": "右后卫", "Sweeper": "清道夫", "Defensive Midfield": "后腰",
    "Central Midfield": "中场", "Attacking Midfield": "前腰", "Left Midfield": "左前卫",
    "Right Midfield": "右前卫", "Left Winger": "左边锋", "Right Winger": "右边锋",
    "Second Striker": "影锋", "Centre-Forward": "中锋",
}

NAT = {
    "Spain": "西班牙", "Brazil": "巴西", "France": "法国", "Germany": "德国",
    "Netherlands": "荷兰", "Italy": "意大利", "Portugal": "葡萄牙", "Argentina": "阿根廷",
    "Uruguay": "乌拉圭", "Colombia": "哥伦比亚", "Ecuador": "厄瓜多尔", "Norway": "挪威",
    "Denmark": "丹麦", "Sweden": "瑞典", "Belgium": "比利时", "Croatia": "克罗地亚",
    "England": "英格兰", "Morocco": "摩洛哥", "Nigeria": "尼日利亚", "Ghana": "加纳",
    "Senegal": "塞内加尔", "Turkey": "土耳其", "Türkiye": "土耳其", "Serbia": "塞尔维亚",
    "Poland": "波兰", "Ukraine": "乌克兰", "Russia": "俄罗斯", "Mexico": "墨西哥",
    "USA": "美国", "United States": "美国", "Japan": "日本", "Korea South": "韩国",
    "Switzerland": "瑞士", "Austria": "奥地利", "Greece": "希腊",
    "Czech Republic": "捷克", "Slovakia": "斯洛伐克", "Slovenia": "斯洛文尼亚",
    "Hungary": "匈牙利", "Romania": "罗马尼亚", "Finland": "芬兰", "Scotland": "苏格兰",
    "Wales": "威尔士", "Ireland": "爱尔兰", "Bosnia-Herzegovina": "波黑",
    "Montenegro": "黑山", "Albania": "阿尔巴尼亚", "Kosovo": "科索沃", "Mali": "马里",
    "Guinea": "几内亚", "Cameroon": "喀麦隆", "DR Congo": "刚果民主共和国",
    "Chile": "智利", "Paraguay": "巴拉圭", "Venezuela": "委内瑞拉",
    "Dominican Republic": "多米尼加", "Cape Verde": "佛得角", "Angola": "安哥拉",
    "Tunisia": "突尼斯", "Algeria": "阿尔及利亚", "Egypt": "埃及",
    "Ivory Coast": "科特迪瓦", "Cote d'Ivoire": "科特迪瓦", "Georgia": "格鲁吉亚",
    "Israel": "以色列", "Iran": "伊朗", "Australia": "澳大利亚", "China": "中国",
    # extras observed in scraped data
    "Iceland": "冰岛", "Canada": "加拿大", "Togo": "多哥", "Niger": "尼日尔",
    "Honduras": "洪都拉斯", "Suriname": "苏里南", "Kenya": "肯尼亚",
    "Bulgaria": "保加利亚", "North Macedonia": "北马其顿", "Slovakia ": "斯洛伐克",
    "Central African Republic": "中非", "Panama": "巴拿马", "Mauritania": "毛里塔尼亚",
    "Cuba": "古巴", "Equatorial Guinea": "赤道几内亚", "Malaysia": "马来西亚",
    "Guinea-Bissau": "几内亚比绍", "Peru": "秘鲁", "Syria": "叙利亚",
    "Sierra Leone": "塞拉利昂", "Benin": "贝宁", "Congo": "刚果", "Burundi": "布隆迪",
    "Philippines": "菲律宾", "Lithuania": "立陶宛", "Jamaica": "牙买加",
    "St. Kitts & Nevis": "圣基茨和尼维斯", "Martinique": "马提尼克",
    "Guadeloupe": "瓜德罗普", "Cyprus": "塞浦路斯",
}


def to_eur(t):
    if not t or t.strip() in ("-", ""):
        return None
    s = t.strip().replace("€", "").strip()
    try:
        if s.endswith("m"):
            return int(round(float(s[:-1]) * 1_000_000))
        if s.endswith("k"):
            return int(round(float(s[:-1]) * 1_000))
        return int(round(float(s)))
    except ValueError:
        return None


def first_nat(raw):
    # Transfermarkt lists multiple nationalities separated by ',' or '/'
    parts = [p.strip() for p in raw.replace("/", ",").split(",") if p.strip()]
    if not parts:
        return None, None
    first = parts[0]
    return NAT.get(first, first), raw


CLUBS = [
    ("皇家马德里", "Real Madrid", 418, """
10|Kylian Mbappé|Centre-Forward|27|France, Cameroon|€180.00m
7|Vinicius Junior|Left Winger|25|Brazil, Spain|€140.00m
5|Jude Bellingham|Attacking Midfield|23|England, Ireland|€130.00m
8|Federico Valverde|Central Midfield|27|Uruguay, Spain|€90.00m
15|Arda Güler|Attacking Midfield|21|Türkiye|€90.00m
14|Aurélien Tchouaméni|Defensive Midfield|26|France, Cameroon|€70.00m
24|Dean Huijsen|Centre-Back|21|Spain, Netherlands|€60.00m
12|Trent Alexander-Arnold|Right-Back|27|England|€60.00m
6|Eduardo Camavinga|Central Midfield|23|France, Congo|€50.00m
18|Álvaro Carreras|Left-Back|23|Spain|€50.00m
11|Rodrygo|Right Winger|25|Brazil, Spain|€45.00m
30|Franco Mastantuono|Right Winger|18|Argentina, Italy|€45.00m
21|Brahim Díaz|Right Winger|26|Morocco, Spain|€35.00m
9|Endrick|Centre-Forward|19|Brazil|€40.00m
16|Gonzalo García|Centre-Forward|22|Spain|€30.00m
45|Thiago Pitarch|Central Midfield|18|Spain, Morocco|€20.00m
3|Éder Militão|Centre-Back|28|Brazil, Spain|€20.00m
17|Raúl Asencio|Centre-Back|23|Spain|€20.00m
1|Thibaut Courtois|Goalkeeper|34|Belgium|€15.00m
13|Andriy Lunin|Goalkeeper|27|Ukraine|€12.00m
20|Fran García|Left-Back|26|Spain|€10.00m
28|Jorge Cestero|Central Midfield|20|Spain|€7.50m
38|César Palacios|Attacking Midfield|21|Spain|€7.50m
19|Dani Ceballos|Central Midfield|29|Spain|€7.00m
22|Antonio Rüdiger|Centre-Back|33|Germany, Sierra Leone|€6.00m
27|Diego Aguado|Centre-Back|19|Spain|€5.00m
36|Joan Martínez|Centre-Back|18|Spain|€5.00m
40|Víctor Valdepeñas|Centre-Back|19|Spain|€5.00m
35|David Jiménez|Right-Back|22|Spain|€5.00m
37|Manuel Ángel|Central Midfield|22|Spain|€5.00m
33|Pol Fortuny|Attacking Midfield|21|Spain|€5.00m
42|Daniel Yáñez|Right Winger|19|Spain|€4.00m
23|Ferland Mendy|Left-Back|31|France, Senegal|€4.00m
2|Daniel Carvajal|Right-Back|34|Spain|€4.00m
26|Fran González|Goalkeeper|21|Spain|€3.00m
4|David Alaba|Centre-Back|34|Austria|€3.00m
48|Lamini Fati|Centre-Back|20|Spain, Guinea-Bissau|€3.00m
32|Jesús Fortea|Right-Back|19|Spain|€3.00m
43|Sergio Mestre|Goalkeeper|21|Spain|€200k
51|Manu Serrano|Left-Back|22|Spain|€600k
46|Álvaro Leiva|Second Striker|21|Spain|€500k
50|Álvaro González|Goalkeeper|19|Spain|€25k
29|Javi Navarro|Goalkeeper|19|Spain|-
"""),
    ("巴塞罗那", "FC Barcelona", 131, """
10|Lamine Yamal|Right Winger|18|Spain|€200.00m
8|Pedri|Central Midfield|23|Spain|€150.00m
16|Fermín López|Attacking Midfield|23|Spain|€100.00m
5|Pau Cubarsí|Centre-Back|19|Spain|€80.00m
11|Raphinha|Centre-Forward|29|Brazil, Italy|€70.00m
23|Jules Koundé|Right-Back|27|France, Benin|€60.00m
20|Dani Olmo|Attacking Midfield|28|Spain|€60.00m
3|Alejandro Balde|Left-Back|22|Spain|€50.00m
7|Ferran Torres|Centre-Forward|26|Spain|€50.00m
13|Joan García|Goalkeeper|25|Spain|€45.00m
14|Marcus Rashford|Left Winger|28|England, St. Kitts & Nevis|€40.00m
24|Eric García|Centre-Back|25|Spain|€40.00m
18|Gerard Martín|Centre-Back|24|Spain|€35.00m
21|Frenkie de Jong|Central Midfield|29|Netherlands|€35.00m
6|Gavi|Central Midfield|21|Spain|€30.00m
22|Marc Bernal|Central Midfield|19|Spain|€30.00m
4|Ronald Araujo|Centre-Back|27|Uruguay, Spain|€20.00m
17|Marc Casadó|Defensive Midfield|22|Spain|€18.00m
19|Roony Bardghji|Right Winger|20|Sweden, Syria|€15.00m
27|Dro Fernández|Attacking Midfield|18|Spain, Philippines|€10.00m
15|Andreas Christensen|Centre-Back|30|Denmark|€8.00m
2|João Cancelo|Right-Back|32|Portugal|€8.00m
9|Robert Lewandowski|Centre-Forward|37|Poland|€7.00m
1|Iñaki Peña|Goalkeeper|27|Spain|€4.00m
36|Álvaro Cortés|Centre-Back|21|Spain|€4.00m
1|Marc ter Stegen|Goalkeeper|34|Germany|€3.00m
43|Tommy Marqués|Defensive Midfield|19|Spain|€3.00m
30|Guille Fernández|Central Midfield|18|Spain|€3.00m
29|Toni Fernández|Attacking Midfield|17|Spain|€3.00m
31|Diego Kochen|Goalkeeper|20|United States, Peru|€1.50m
26|Jofre Torrents|Left-Back|19|Spain|€1.00m
37|Dani Rodríguez|Right Winger|20|Spain|€1.00m
41|Juan Hernández|Attacking Midfield|18|Spain|€2.00m
42|Xavi Espart|Right-Back|19|Spain|€5.00m
25|Wojciech Szczesny|Goalkeeper|36|Poland|€800k
33|Eder Aller|Goalkeeper|19|Spain|€50k
"""),
    ("马德里竞技", "Atlético de Madrid", 13, """
19|Julián Alvarez|Centre-Forward|26|Argentina, Italy|€100.00m
8|Pablo Barrios|Central Midfield|23|Spain|€55.00m
10|Álex Baena|Left Winger|24|Spain|€40.00m
22|Ademola Lookman|Left Winger|28|Nigeria, England|€40.00m
20|Giuliano Simeone|Right Winger|23|Argentina, Italy|€40.00m
17|Dávid Hancko|Centre-Back|28|Slovakia|€35.00m
18|Marc Pubill|Centre-Back|23|Spain|€35.00m
3|Matteo Ruggeri|Left-Back|23|Italy|€28.00m
23|Nico González|Left Winger|28|Argentina, Italy|€22.00m
24|Robin Le Normand|Centre-Back|29|Spain, France|€20.00m
14|Marcos Llorente|Right-Back|31|Spain|€20.00m
4|Rodrigo Mendoza|Central Midfield|21|Spain|€20.00m
5|Johnny Cardoso|Central Midfield|24|United States, Italy|€20.00m
9|Alexander Sørloth|Centre-Forward|30|Norway|€18.00m
13|Jan Oblak|Goalkeeper|33|Slovenia|€15.00m
16|Nahuel Molina|Right-Back|28|Argentina|€15.00m
11|Thiago Almada|Attacking Midfield|25|Argentina, Italy|€15.00m
21|Obed Vargas|Central Midfield|20|Mexico, Spain|€10.00m
2|José María Giménez|Centre-Back|31|Uruguay, Spain|€9.00m
7|Antoine Griezmann|Second Striker|35|France|€8.00m
6|Koke|Central Midfield|34|Spain|€5.00m
15|Clément Lenglet|Centre-Back|31|France|€4.00m
1|Juan Musso|Goalkeeper|32|Argentina, Italy|€3.00m
"""),
    ("比利亚雷亚尔", "Villarreal CF", 1050, """
20|Alberto Moleiro|Left Winger|22|Spain, Cuba|€50.00m
18|Pape Gueye|Central Midfield|27|Senegal, France|€40.00m
9|Georges Mikautadze|Centre-Forward|25|Georgia, France|€30.00m
12|Renato Veiga|Centre-Back|22|Portugal, Cape Verde|€25.00m
15|Santiago Mouriño|Right-Back|24|Uruguay, Spain|€20.00m
2|Logan Costa|Centre-Back|25|Cape Verde, France|€15.00m
6|Pau Navarro|Centre-Back|21|Spain|€15.00m
1|Luiz Júnior|Goalkeeper|25|Brazil, Portugal|€12.00m
4|Rafa Marín|Centre-Back|24|Spain|€12.00m
17|Tajon Buchanan|Right Winger|27|Canada, Jamaica|€12.00m
23|Sergi Cardona|Left-Back|26|Spain|€9.00m
8|Juan Foyth|Centre-Back|28|Argentina, Spain|€8.00m
14|Santi Comesaña|Central Midfield|29|Spain|€8.00m
21|Tani Oluwaseyi|Centre-Forward|26|Canada, Nigeria|€7.00m
19|Nicolas Pépé|Right Winger|31|Cote d'Ivoire, France|€6.00m
22|Ayoze Pérez|Centre-Forward|32|Spain|€5.00m
25|Arnau Tenas|Goalkeeper|25|Spain|€4.00m
3|Alex Freeman|Right-Back|21|United States|€3.50m
13|Diego Conde|Goalkeeper|27|Spain|€3.00m
37|Carlos Macià|Central Midfield|17|Spain|€3.00m
11|Alfon González|Left Winger|27|Spain|€3.00m
5|Willy Kambwala|Centre-Back|21|DR Congo, France|€3.00m
24|Alfonso Pedraza|Left-Back|30|Spain|€2.50m
7|Gerard Moreno|Centre-Forward|34|Spain|€2.50m
16|Thomas Partey|Defensive Midfield|33|Ghana|€2.00m
10|Dani Parejo|Central Midfield|37|Spain|€1.00m
32|Hugo López|Centre-Forward|19|Spain|€1.00m
"""),
    ("皇家社会", "Real Sociedad", 681, """
10|Mikel Oyarzabal|Centre-Forward|29|Spain|€25.00m
31|Jon Martín|Centre-Back|20|Spain|€25.00m
4|Jon Gorrotxategi|Defensive Midfield|24|Spain|€25.00m
14|Takefusa Kubo|Right Winger|25|Japan|€20.00m
9|Orri Óskarsson|Centre-Forward|21|Iceland|€20.00m
7|Ander Barrenetxea|Left Winger|24|Spain|€18.00m
17|Sergio Gómez|Left-Back|25|Spain|€15.00m
2|Jon Aramburu|Right-Back|23|Venezuela, Spain|€15.00m
8|Beñat Turrientes|Central Midfield|24|Spain|€10.00m
24|Luka Sucic|Central Midfield|23|Croatia|€10.00m
1|Álex Remiro|Goalkeeper|31|Spain|€9.00m
21|Arsen Zakharyan|Attacking Midfield|23|Russia|€9.00m
23|Brais Méndez|Attacking Midfield|29|Spain|€8.00m
18|Carlos Soler|Central Midfield|29|Spain|€7.00m
15|Pablo Marín|Attacking Midfield|22|Spain|€7.00m
5|Igor Zubeldia|Centre-Back|29|Spain|€6.00m
12|Yangel Herrera|Central Midfield|28|Venezuela, Spain|€6.00m
11|Gonçalo Guedes|Left Winger|29|Portugal|€6.00m
22|Wesley|Left Winger|21|Brazil|€4.00m
16|Duje Caleta-Car|Centre-Back|29|Croatia|€2.80m
3|Aihen Muñoz|Left-Back|28|Spain|€2.50m
19|Jon Karrikaburu|Centre-Forward|23|Spain|€1.80m
6|Aritz Elustondo|Centre-Back|32|Spain|€1.50m
13|Unai Marrero|Goalkeeper|24|Spain|€1.00m
20|Álvaro Odriozola|Right-Back|30|Spain|€800k
"""),
    ("皇家贝蒂斯", "Real Betis Balompié", 150, """
10|Abde Ezzalzouli|Left Winger|24|Morocco, Spain|€40.00m
7|Antony|Right Winger|26|Brazil|€40.00m
4|Natan|Centre-Back|25|Brazil|€25.00m
6|Sergi Altimira|Defensive Midfield|24|Spain|€20.00m
19|Cucho Hernández|Centre-Forward|27|Colombia, Spain|€18.00m
16|Valentín Gómez|Centre-Back|23|Argentina, Spain|€12.00m
14|Sofyan Amrabat|Defensive Midfield|29|Morocco, Netherlands|€10.00m
18|Nelson Deossa|Central Midfield|26|Colombia|€9.00m
8|Pablo Fornals|Central Midfield|30|Spain|€8.00m
20|Giovani Lo Celso|Attacking Midfield|30|Argentina, Italy|€8.00m
52|Pablo García|Right Winger|20|Spain|€8.00m
1|Álvaro Valles|Goalkeeper|28|Spain|€7.00m
15|Álvaro Fidalgo|Central Midfield|29|Mexico, Spain|€6.00m
40|Ángel Ortiz|Right-Back|21|Spain|€4.00m
21|Marc Roca|Defensive Midfield|29|Spain|€4.00m
17|Rodrigo Riquelme|Left Winger|26|Spain|€4.00m
24|Aitor Ruibal|Right Winger|30|Spain|€4.00m
23|Junior Firpo|Left-Back|29|Dominican Republic, Spain|€3.50m
22|Isco|Attacking Midfield|34|Spain|€3.50m
25|Pau López|Goalkeeper|31|Spain|€2.50m
3|Diego Llorente|Centre-Back|32|Spain|€2.50m
2|Héctor Bellerín|Right-Back|31|Spain|€2.40m
12|Ricardo Rodríguez|Left-Back|33|Switzerland, Chile|€1.40m
9|Chimy Ávila|Centre-Forward|32|Argentina, Spain|€1.20m
11|Cédric Bakambu|Centre-Forward|35|DR Congo, France|€1.20m
5|Marc Bartra|Centre-Back|35|Spain|€900k
13|Adrián San Miguel|Goalkeeper|39|Spain|€300k
"""),
    ("毕尔巴鄂竞技", "Athletic Bilbao", 621, """
10|Nico Williams|Left Winger|23|Spain, Ghana|€40.00m
18|Mikel Jauregizar|Central Midfield|22|Spain|€30.00m
8|Oihan Sancet|Attacking Midfield|26|Spain|€25.00m
1|Unai Simón|Goalkeeper|29|Spain|€22.00m
3|Dani Vivian|Centre-Back|26|Spain|€20.00m
24|Beñat Prados|Central Midfield|25|Spain|€15.00m
14|Aymeric Laporte|Centre-Back|32|Spain, France|€8.00m
9|Iñaki Williams|Centre-Forward|32|Ghana, Spain|€8.00m
23|Robert Navarro|Right Winger|24|Spain|€6.00m
12|Jesús Areso|Right-Back|26|Spain|€5.00m
30|Alejandro Rego|Central Midfield|23|Spain|€5.00m
20|Unai Gómez|Attacking Midfield|23|Spain|€5.00m
11|Gorka Guruzeta|Centre-Forward|29|Spain|€5.00m
4|Aitor Paredes|Centre-Back|26|Spain|€7.50m
7|Álex Berenguer|Left Winger|30|Spain|€4.00m
27|Álex Padilla|Goalkeeper|22|Mexico, Spain|€3.00m
2|Andoni Gorosabel|Right-Back|29|Spain|€3.00m
21|Maroan Sannadi|Centre-Forward|25|Morocco, Spain|€3.00m
19|Adama Boiro|Left-Back|24|Spain, Senegal|€2.50m
44|Selton Sánchez|Central Midfield|19|Spain, Brazil|€2.80m
16|Iñigo Ruiz de Galarreta|Central Midfield|32|Spain|€2.00m
22|Nico Serrano|Left Winger|23|Spain|€1.50m
25|Urko Izeta|Centre-Forward|26|Spain|€1.40m
6|Mikel Vesga|Defensive Midfield|33|Spain|€1.20m
17|Yuri Berchiche|Left-Back|36|Spain, Algeria|€1.00m
15|Iñigo Lekue|Right-Back|33|Spain|€1.00m
5|Yeray Álvarez|Centre-Back|31|Spain|€900k
13|Unai Egiluz|Centre-Back|24|Spain|€400k
"""),
    ("塞尔塔", "Celta de Vigo", 940, """
19|Williot Swedberg|Left Winger|22|Sweden|€20.00m
32|Javi Rodríguez|Centre-Back|23|Spain|€18.00m
3|Óscar Mingueza|Right-Back|27|Spain|€18.00m
8|Fer López|Attacking Midfield|22|Spain|€16.00m
6|Ilaix Moriba|Central Midfield|23|Guinea / Spain|€15.00m
16|Miguel Román|Central Midfield|23|Spain|€15.00m
5|Sergio Carreira|Right-Back|25|Spain|€12.00m
9|Ferran Jutglà|Right Winger|27|Spain|€10.00m
13|Ionuț Radu|Goalkeeper|29|Romania|€9.00m
23|Hugo Álvarez|Left Winger|22|Spain|€8.00m
39|Jones El-Abdellaoui|Right Winger|20|Morocco / Norway|€8.00m
17|Javi Rueda|Right-Back|24|Spain|€6.00m
22|Hugo Sotelo|Central Midfield|22|Spain|€5.00m
2|Carl Starfelt|Centre-Back|31|Sweden|€4.50m
29|Yoel Lago|Centre-Back|22|Spain|€4.00m
14|Álvaro Núñez|Right-Back|25|Spain|€4.00m
18|Pablo Durán|Centre-Forward|25|Spain|€4.00m
7|Borja Iglesias|Centre-Forward|33|Spain|€2.80m
24|Carlos Domínguez|Centre-Back|25|Spain|€2.00m
12|Manu Fernández|Centre-Back|25|Spain|€1.50m
10|Iago Aspas|Centre-Forward|38|Spain|€1.60m
20|Marcos Alonso|Centre-Back|35|Spain|€1.20m
4|Joseph Aidoo|Centre-Back|30|Ghana|€1.00m
15|Matías Vecino|Central Midfield|34|Uruguay / Italy|€1.00m
1|Iván Villar|Goalkeeper|28|Spain|€900k
21|Mihailo Ristic|Left-Back|30|Serbia / Bosnia-Herzegovina|€800k
11|Franco Cervi|Left Winger|32|Argentina / Italy|€600k
25|Marc Vidal|Goalkeeper|26|Spain|€300k
"""),
    ("赫罗纳", "Girona FC", 12321, """
12|Vitor Reis|Centre-Back|20|Brazil|€30.00m
14|Claudio Echeverri|Attacking Midfield|20|Argentina|€15.00m
15|Viktor Tsygankov|Right Winger|28|Ukraine|€15.00m
19|Vladyslav Vanat|Centre-Forward|24|Ukraine|€15.00m
4|Arnau Martínez|Right-Back|23|Spain|€10.00m
18|Azzedine Ounahi|Central Midfield|26|Morocco|€10.00m
21|Bryan Gil|Left Winger|25|Spain|€8.00m
3|Joel Roca|Left Winger|21|Spain|€6.00m
23|Iván Martín|Central Midfield|27|Spain|€5.00m
8|Fran Beltrán|Central Midfield|27|Spain|€4.00m
22|Marc ter Stegen|Goalkeeper|34|Germany|€3.00m
16|Alejandro Francés|Centre-Back|23|Spain|€3.00m
24|Álex Moreno|Left-Back|33|Spain|€3.00m
2|Hugo Rincón|Right-Back|23|Spain|€3.50m
9|Abel Ruiz|Centre-Forward|26|Spain|€2.00m
13|Paulo Gazzaniga|Goalkeeper|34|Argentina, Italy|€1.80m
6|Donny van de Beek|Central Midfield|29|Netherlands|€1.80m
11|Thomas Lemar|Attacking Midfield|30|France, Guadeloupe|€1.80m
17|Daley Blind|Centre-Back|36|Netherlands|€1.20m
20|Axel Witsel|Defensive Midfield|37|Belgium, Martinique|€1.20m
1|Rubén Blanco|Goalkeeper|30|Spain|€700k
7|Cristhian Stuani|Centre-Forward|39|Uruguay, Italy|€700k
5|David López|Centre-Back|36|Spain|€600k
29|Lass Kourouma|Central Midfield|22|Guinea, Spain|€500k
25|Vladyslav Krapyvtsov|Goalkeeper|21|Ukraine|€300k
"""),
    ("塞维利亚", "Sevilla FC", 368, """
18|Lucien Agoumé|Defensive Midfield|24|France, Cameroon|€15.00m
9|Akor Adams|Centre-Forward|26|Nigeria|€15.00m
4|Kike Salas|Centre-Back|24|Spain|€14.00m
2|José Ángel Carmona|Right-Back|24|Spain|€12.00m
11|Rubén Vargas|Left Winger|27|Switzerland, Dominican Republic|€12.00m
36|Oso|Left-Back|22|Spain, Argentina|€10.00m
16|Juanlu Sánchez|Right-Back|22|Spain|€10.00m
19|Batista Mendy|Defensive Midfield|26|France, Guinea-Bissau|€7.50m
20|Djibril Sow|Central Midfield|29|Switzerland, Senegal|€7.50m
32|Andrés Castrín|Centre-Back|23|Spain|€6.00m
12|Gabriel Suazo|Left-Back|28|Chile|€6.00m
7|Isaac Romero|Centre-Forward|26|Spain|€5.00m
21|Chidera Ejuke|Left Winger|28|Nigeria|€4.00m
17|Neal Maupay|Centre-Forward|29|France, Argentina|€4.00m
1|Odysseas Vlachodimos|Goalkeeper|32|Greece, Germany|€3.00m
14|Peque Fernández|Second Striker|23|Spain|€3.00m
23|Marcão|Centre-Back|30|Brazil, Spain|€2.50m
6|Nemanja Gudelj|Defensive Midfield|34|Serbia, Netherlands|€2.00m
15|Fábio Cardoso|Centre-Back|32|Portugal|€1.50m
28|Manu Bueno|Central Midfield|21|Spain|€1.50m
5|Tanguy Nianzou|Centre-Back|24|France, Cote d'Ivoire|€1.20m
10|Alexis Sánchez|Second Striker|37|Chile|€1.20m
3|César Azpilicueta|Right-Back|36|Spain|€1.00m
8|Joan Jordán|Central Midfield|31|Spain|€1.00m
24|Adnan Januzaj|Right Winger|31|Belgium, Kosovo|€1.00m
13|Ørjan Nyland|Goalkeeper|35|Norway|€800k
22|Federico Gattoni|Centre-Back|27|Argentina, Italy|€800k
29|Miguel Sierra|Right Winger|21|Spain|€300k
"""),
    ("瓦伦西亚", "Valencia CF", 1049, """
8|Javi Guerra|Central Midfield|23|Spain|€25.00m
9|Hugo Duro|Centre-Forward|26|Spain|€12.00m
25|Julen Agirrezabala|Goalkeeper|25|Spain|€9.00m
5|César Tárrega|Centre-Back|24|Spain|€9.00m
16|Diego López|Right Winger|24|Spain|€9.00m
18|Pepelu|Defensive Midfield|27|Spain|€8.00m
17|Largie Ramazani|Left Winger|25|Belgium, Burundi|€8.00m
15|Lucas Beltrán|Centre-Forward|25|Argentina, Italy|€8.00m
23|Filip Ugrinic|Central Midfield|27|Switzerland|€6.00m
10|André Almeida|Attacking Midfield|26|Portugal|€6.00m
3|José Copete|Centre-Back|26|Spain|€5.00m
14|José Gayà|Left-Back|31|Spain|€4.00m
21|Jesús Vázquez|Left-Back|23|Spain|€4.00m
2|Guido Rodríguez|Defensive Midfield|32|Argentina, Italy|€4.00m
6|Umar Sadiq|Centre-Forward|29|Nigeria|€4.00m
7|Arnaut Danjuma|Left Winger|29|Netherlands, Nigeria|€3.00m
4|Unai Núñez|Centre-Back|29|Spain|€3.50m
24|Eray Cömert|Centre-Back|28|Switzerland, Türkiye|€2.50m
22|Baptiste Santamaria|Defensive Midfield|31|France|€2.50m
12|Thierry Correia|Right Midfield|27|Portugal, Cape Verde|€2.50m
1|Stole Dimitrievski|Goalkeeper|32|North Macedonia, Spain|€2.00m
11|Luis Rioja|Right Winger|32|Spain|€1.80m
20|Renzo Saravia|Right-Back|33|Argentina|€1.40m
19|Dani Raba|Second Striker|30|Spain|€1.20m
13|Cristian Rivero|Goalkeeper|28|Spain|€100k
"""),
    ("西班牙人", "RCD Espanyol Barcelona", 714, """
22|Carlos Romero|Left-Back|24|Spain|€25.00m
23|Omar El Hilali|Right-Back|22|Morocco, Spain|€15.00m
4|Urko González de Zárate|Defensive Midfield|25|Spain|€12.00m
24|Tyrhys Dolan|Right Winger|24|England|€10.00m
9|Roberto Fernández|Centre-Forward|23|Spain|€10.00m
7|Javi Puado|Left Winger|28|Spain|€7.50m
16|Cyril Ngonge|Right Winger|26|Belgium, DR Congo|€7.00m
10|Pol Lozano|Central Midfield|26|Spain|€6.00m
8|Edu Expósito|Central Midfield|29|Spain|€5.00m
38|Clemens Riedel|Centre-Back|22|Germany|€4.00m
14|Ramón Terrats|Central Midfield|25|Spain|€3.00m
17|Jofre Carreras|Right Winger|25|Spain|€3.00m
18|Charles Pickel|Defensive Midfield|29|DR Congo, Switzerland|€2.50m
5|Fernando Calero|Centre-Back|30|Spain|€2.00m
12|José Salinas|Left-Back|25|Spain|€2.00m
2|Rubén Sánchez|Right-Back|25|Spain|€1.80m
20|Antoniu Roca|Right Winger|23|Spain|€1.80m
15|Miguel Rubio|Centre-Back|28|Spain|€1.50m
11|Pere Milla|Left Winger|33|Spain|€1.00m
6|Leandro Cabrera|Centre-Back|35|Uruguay, Spain|€900k
13|Marko Dmitrovic|Goalkeeper|34|Serbia|€700k
19|Kike García|Centre-Forward|36|Spain|€700k
1|Ángel Fortuño|Goalkeeper|24|Spain|€300k
30|Pol Tristán|Goalkeeper|24|Spain|€50k
"""),
    ("埃尔切", "Elche CF", 1531, """
22|David Affengruber|Centre-Back|25|Austria|€20.00m
39|Héctor Fort|Right-Back|19|Spain|€12.00m
20|Álvaro Rodríguez|Centre-Forward|21|Uruguay, Spain|€10.00m
11|Germán Valera|Left Winger|24|Spain, Lithuania|€6.00m
14|Aleix Febas|Central Midfield|30|Spain|€5.00m
42|Buba Sangaré|Right-Back|18|Spain, Mali|€4.50m
13|Iñaki Peña|Goalkeeper|27|Spain|€4.00m
16|Martim Neto|Central Midfield|23|Portugal|€4.00m
10|Rafa Mir|Centre-Forward|29|Spain|€4.00m
23|Víctor Chust|Centre-Back|26|Spain|€3.50m
8|Marc Aguado|Defensive Midfield|26|Spain|€3.50m
9|André Silva|Centre-Forward|30|Portugal|€3.00m
3|Adrià Pedrosa|Left-Back|28|Spain|€2.80m
5|Federico Redondo|Defensive Midfield|23|Argentina, Spain|€2.50m
24|Lucas Cepeda|Left Winger|23|Chile|€2.50m
19|Grady Diangana|Right Winger|28|DR Congo, England|€2.00m
12|Gonzalo Villar|Central Midfield|28|Spain|€1.80m
15|Tete Morente|Left Winger|29|Spain|€1.80m
45|Alejandro Iturbe|Goalkeeper|22|Spain|€1.40m
21|Léo Pétrot|Centre-Back|29|France|€1.50m
18|John Donald|Centre-Back|25|Spain, Nigeria|€1.00m
7|Yago Santiago|Left Winger|23|Spain|€1.00m
32|Adam Boayar|Second Striker|20|Morocco, Spain|€800k
6|Pedro Bigas|Centre-Back|36|Spain|€300k
1|Matías Dituro|Goalkeeper|39|Argentina, Chile|€100k
17|Josan|Right Winger|36|Spain|€100k
"""),
    ("莱万特", "Levante UD", 3368, """
19|Carlos Espí|Centre-Forward|20|Spain|€20.00m
24|Carlos Álvarez|Attacking Midfield|22|Spain|€15.00m
21|Karl Etta Eyong|Centre-Forward|22|Cameroon|€15.00m
9|Iván Romero|Centre-Forward|25|Spain|€8.00m
2|Matías Moreno|Centre-Back|22|Argentina|€6.00m
23|Manu Sánchez|Left-Back|25|Spain|€6.00m
3|Alan Matturro|Centre-Back|21|Uruguay, Italy|€4.00m
4|Adrián Dela|Centre-Back|27|Spain|€4.00m
14|Ugo Raghouber|Defensive Midfield|22|France|€3.00m
10|Pablo Martínez|Central Midfield|28|Spain|€3.00m
8|Jon Ander Olasagasti|Central Midfield|25|Spain|€2.50m
22|Jeremy Toljan|Right-Back|31|Germany, United States|€2.00m
16|Kervin Arriaga|Defensive Midfield|28|Honduras|€2.00m
7|Roger Brugué|Left Winger|29|Spain|€2.00m
26|Kareem Tunde|Right Winger|20|Spain, Nigeria|€2.00m
13|Mathew Ryan|Goalkeeper|34|Australia, Scotland|€1.80m
20|Oriol Rey|Defensive Midfield|28|Spain|€1.80m
18|Iker Losada|Attacking Midfield|24|Spain|€1.80m
12|Unai Vencedor|Central Midfield|25|Spain|€1.60m
1|Pablo Campos|Goalkeeper|24|Spain|€1.50m
27|Paco Cortés|Left Winger|18|Spain|€1.50m
17|Víctor García|Right Winger|28|Spain|€1.50m
6|Diego Pampín|Left-Back|26|Spain|€1.00m
55|Tay Abed|Right Winger|21|Israel, Spain|€1.00m
5|Unai Elgezabal|Centre-Back|33|Spain|€500k
29|Nacho Pérez|Right-Back|17|Spain|€300k
11|José Luis Morales|Centre-Forward|38|Spain|€200k
"""),
    ("巴列卡诺", "Rayo Vallecano", 367, """
2|Andrei Rațiu|Right-Back|28|Romania, Spain|€18.00m
12|Ilias Akhomach|Right Winger|22|Morocco, Spain|€12.00m
19|Jorge de Frutos|Right Winger|29|Spain|€12.00m
3|Pep Chavarría|Left-Back|28|Spain|€10.00m
32|Nobel Mendy|Centre-Back|21|Senegal, Guinea-Bissau|€7.50m
13|Augusto Batalla|Goalkeeper|30|Argentina, Italy|€6.00m
9|Alemão|Centre-Forward|28|Brazil, Poland|€4.00m
16|Abdul Mumin|Centre-Back|28|Ghana, Nigeria|€3.00m
4|Pedro Díaz|Central Midfield|28|Spain|€3.00m
10|Sergio Camello|Centre-Forward|25|Spain|€3.00m
7|Isi Palazón|Second Striker|31|Spain|€2.80m
17|Unai López|Central Midfield|30|Spain|€2.50m
21|Fran Pérez|Right Winger|23|Spain|€2.50m
5|Luiz Felipe|Centre-Back|29|Italy, Brazil|€2.00m
33|Jozhua Vertrouwd|Centre-Back|21|Netherlands|€2.00m
23|Óscar Valentín|Central Midfield|31|Spain|€2.00m
1|Dani Cárdenas|Goalkeeper|29|Spain|€1.80m
24|Florian Lejeune|Centre-Back|35|France|€1.80m
6|Pathé Ciss|Central Midfield|32|Senegal|€1.80m
18|Álvaro García|Left Winger|33|Spain|€1.50m
14|Carlos Martín|Right Winger|24|Spain|€1.50m
15|Gerard Gumbau|Defensive Midfield|31|Spain|€1.20m
20|Iván Balliu|Right-Back|34|Albania, Spain|€1.00m
11|Randy Nteka|Attacking Midfield|28|Angola, France|€1.00m
22|Alfonso Espino|Left-Back|34|Uruguay, Spain|€900k
28|Samu Becerra|Central Midfield|20|Spain|€300k
8|Óscar Trejo|Attacking Midfield|38|Argentina, Italy|€300k
"""),
    ("奥萨苏纳", "CA Osasuna", 331, """
21|Víctor Muñoz|Left Winger|22|Spain|€30.00m
22|Enzo Boyomo|Centre-Back|24|Cameroon, France|€15.00m
10|Aimar Oroz|Attacking Midfield|24|Spain|€7.50m
7|Jon Moncayola|Central Midfield|28|Spain|€7.00m
5|Jorge Herrando|Centre-Back|25|Spain|€3.50m
23|Abel Bretones|Left-Back|25|Spain|€3.50m
15|Raúl Moro|Left Winger|23|Spain|€3.50m
19|Valentin Rosier|Right-Back|29|France, Guadeloupe|€3.00m
9|Raúl García|Centre-Forward|25|Spain|€3.00m
1|Sergio Herrera|Goalkeeper|33|Spain|€2.80m
17|Ante Budimir|Centre-Forward|34|Croatia|€2.80m
24|Alejandro Catena|Centre-Back|31|Spain|€2.60m
6|Lucas Torró|Defensive Midfield|31|Spain|€2.50m
8|Iker Muñoz|Defensive Midfield|23|Spain|€2.00m
20|Javi Galán|Left-Back|31|Spain|€1.80m
14|Rubén García|Right Winger|32|Spain|€1.60m
16|Moi Gómez|Attacking Midfield|32|Spain|€1.50m
11|Kike Barja|Right Winger|29|Spain|€1.50m
2|Iker Benito|Right Winger|23|Spain|€1.40m
3|Juan Cruz|Left-Back|33|Spain|€1.00m
29|Asier Osambela|Central Midfield|21|Spain|€1.00m
41|Iñigo Arguibide|Right-Back|21|Spain|€800k
13|Aitor Fernández|Goalkeeper|35|Spain|€500k
"""),
    ("赫塔费", "Getafe CF", 3709, """
6|Mario Martín|Defensive Midfield|22|Spain|€10.00m
10|Martín Satriano|Centre-Forward|25|Uruguay, Italy|€10.00m
8|Mauro Arambarri|Central Midfield|30|Uruguay, Spain|€8.00m
9|Borja Mayoral|Centre-Forward|29|Spain|€6.00m
21|Juan Iglesias|Right-Back|27|Spain|€5.00m
3|Abdel Abqar|Centre-Back|27|Morocco|€3.50m
5|Luis Milla|Central Midfield|31|Spain|€3.50m
20|Veljko Birmancevic|Left Winger|28|Serbia|€3.50m
23|Adrián Liso|Left Winger|21|Spain|€3.00m
13|David Soria|Goalkeeper|33|Spain|€2.80m
24|Zaid Romero|Centre-Back|26|Argentina, Syria|€2.50m
11|Abu Kamara|Right Winger|22|England, Sierra Leone|€2.50m
19|Luis Vázquez|Centre-Forward|25|Argentina|€2.50m
1|Jiri Letacek|Goalkeeper|27|Czech Republic|€2.00m
15|Sebastián Boselli|Centre-Back|22|Uruguay, Italy|€1.50m
18|Álex Sancris|Right Winger|29|Spain|€1.50m
2|Dakonam Djené|Centre-Back|34|Togo|€1.40m
14|Javi Muñoz|Central Midfield|31|Spain|€1.20m
16|Diego Rico|Left-Back|33|Spain|€1.00m
26|Davinchi|Left-Back|18|Spain|€1.00m
22|Domingos Duarte|Centre-Back|31|Portugal|€800k
17|Kiko Femenía|Right-Back|35|Spain|€700k
31|Ismael Bekhoucha|Right-Back|21|Morocco, Spain|€300k
12|Allan Nyom|Right-Back|38|Cameroon, France|€100k
"""),
    ("马略卡", "RCD Mallorca", 237, """
12|Samú Costa|Defensive Midfield|25|Portugal|€15.00m
17|Jan Virgili|Left Winger|19|Spain|€15.00m
1|Leo Román|Goalkeeper|25|Spain|€6.00m
20|Pablo Torre|Attacking Midfield|23|Spain|€5.00m
7|Vedat Muriqi|Centre-Forward|32|Kosovo, Albania|€4.50m
18|Mateo Joseph|Centre-Forward|22|Spain, England|€3.50m
4|Marash Kumbulla|Centre-Back|26|Albania, Italy|€3.00m
24|Martin Valjent|Centre-Back|30|Slovakia|€3.00m
23|Pablo Maffeo|Right-Back|28|Argentina, Spain|€3.00m
10|Sergi Darder|Central Midfield|32|Spain|€3.00m
15|Zito Luvumbo|Right Winger|24|Angola|€3.00m
8|Manu Morlanes|Central Midfield|27|Spain|€2.40m
6|Antonio Sánchez|Central Midfield|29|Spain|€2.00m
22|Johan Mojica|Left-Back|33|Colombia, Spain|€1.50m
11|Takuma Asano|Right Winger|31|Japan|€1.50m
13|Lucas Bergström|Goalkeeper|23|Finland|€1.40m
3|Toni Lato|Left-Back|28|Spain|€1.40m
2|Mateu Morey|Right-Back|26|Spain|€1.40m
27|David López|Centre-Back|23|Spain|€1.20m
21|Antonio Raíllo|Centre-Back|34|Spain|€1.00m
19|Javi Llabrés|Left Winger|23|Spain|€800k
30|Justin Kalumba|Right Winger|21|France, DR Congo|€800k
9|Abdón Prats|Centre-Forward|33|Spain|€800k
5|Omar Mascarell|Defensive Midfield|33|Equatorial Guinea, Spain|€700k
41|Jan Salas|Central Midfield|20|Spain|€500k
25|Iván Cuéllar|Goalkeeper|42|Spain|€100k
"""),
    ("阿拉维斯", "Deportivo Alavés", 1108, """
8|Antonio Blanco|Defensive Midfield|25|Spain|€10.00m
11|Toni Martínez|Centre-Forward|29|Spain|€7.50m
1|Antonio Sivera|Goalkeeper|29|Spain|€6.00m
5|Jon Pacheco|Centre-Back|25|Spain|€5.00m
15|Lucas Boyé|Centre-Forward|30|Argentina, Italy|€5.00m
3|Youssef Enríquez|Left-Back|20|Morocco, Spain|€4.00m
24|Victor Parada|Left-Back|24|Spain|€4.00m
19|Pablo Ibáñez|Central Midfield|27|Spain|€4.00m
14|Nahuel Tenaglia|Right-Back|30|Argentina, Italy|€3.00m
10|Carles Aleñá|Central Midfield|28|Spain|€3.00m
7|Ángel Pérez|Right Winger|24|Spain|€3.00m
6|Ander Guevara|Central Midfield|28|Spain|€2.50m
21|Abde Rebbach|Left Winger|27|Algeria, Spain|€2.50m
17|Jonny Otto|Right-Back|32|Spain|€2.20m
18|Jon Guridi|Central Midfield|31|Spain|€1.80m
20|Calebe|Attacking Midfield|26|Brazil|€1.80m
16|Ville Koski|Centre-Back|24|Finland|€1.50m
22|Ibrahim Diabate|Centre-Forward|26|Cote d'Ivoire|€1.50m
23|Carlos Protesoni|Defensive Midfield|28|Uruguay, Italy|€1.00m
4|Denis Suárez|Attacking Midfield|32|Spain|€1.00m
9|Mariano Díaz|Centre-Forward|32|Dominican Republic, Spain|€300k
13|Raúl Fernández|Goalkeeper|38|Spain|€100k
2|Facundo Garcés|Centre-Back|26|Malaysia, Argentina|-
"""),
    ("皇家奥维耶多", "Real Oviedo", 2497, """
16|David Carmo|Centre-Back|26|Angola, Portugal|€5.00m
25|Javi López|Left-Back|24|Spain|€5.00m
15|Thiago Fernández|Left Winger|22|Argentina|€4.50m
7|Ilyas Chaira|Left Winger|25|Morocco, Spain|€4.00m
9|Federico Viñas|Centre-Forward|28|Uruguay|€4.00m
10|Haissem Hassan|Right Winger|24|Egypt, France|€3.50m
17|Thiago Borbas|Centre-Forward|24|Uruguay|€3.50m
13|Aarón Escandell|Goalkeeper|30|Spain|€3.00m
23|Nicolás Fonseca|Defensive Midfield|27|Uruguay, Italy|€3.00m
11|Santiago Colombatto|Defensive Midfield|29|Argentina, Italy|€2.50m
5|Alberto Reina|Central Midfield|28|Spain|€2.00m
1|Horațiu Moldovan|Goalkeeper|28|Romania|€1.80m
20|Leander Dendoncker|Defensive Midfield|31|Belgium|€1.80m
3|Rahim Alhassane|Left-Back|24|Niger, Spain|€1.50m
6|Kwasi Sibo|Central Midfield|28|Ghana|€1.40m
21|Luka Ilic|Attacking Midfield|26|Serbia|€1.40m
22|Nacho Vidal|Right-Back|31|Spain|€1.20m
2|Eric Bailly|Centre-Back|32|Cote d'Ivoire|€1.20m
4|David Costas|Centre-Back|31|Spain|€1.20m
27|Pablo Agudín|Attacking Midfield|18|Spain|€1.00m
12|Dani Calvo|Centre-Back|32|Spain|€900k
19|Álex Forés|Centre-Forward|25|Spain|€700k
24|Lucas Ahijado|Right-Back|31|Spain|€600k
14|Ovie Ejaria|Left Winger|28|England, Nigeria|€400k
8|Santi Cazorla|Central Midfield|41|Spain|€200k
"""),
]

out_clubs = []
report = []
for zh, en, cid, block in CLUBS:
    rows = []
    for line in block.strip().split("\n"):
        line = line.strip()
        if not line:
            continue
        f = [x.strip() for x in line.split("|")]
        if len(f) != 6:
            raise ValueError("bad row in %s: %r" % (en, line))
        no_s, name, pos_raw, age_s, nat_raw, val = f
        if no_s == "-" or no_s == "":
            continue  # no shirt number -> not first team
        eur = to_eur(val)
        nat_zh, nat_raw_keep = first_nat(nat_raw)
        rows.append({
            "no": int(no_s),
            "name": name,
            "pos": POS.get(pos_raw, pos_raw),
            "posRaw": pos_raw,
            "age": int(age_s),
            "nat": nat_zh,
            "natRaw": nat_raw_keep,
            "valueEur": eur,
            "valueText": ("数据缺失" if eur is None else val),
            "_sort": eur if eur is not None else 0,
        })
    rows.sort(key=lambda r: (-r["_sort"],))
    top = rows[:12]
    for r in top:
        r.pop("_sort", None)
    out_clubs.append({"clubZh": zh, "club": en, "clubId": cid, "players": top})
    report.append((zh, len(rows), len(top)))

data = {
    "league": "西甲",
    "leagueZh": "西班牙甲级联赛",
    "season": "2025/26",
    "valueAsOf": None,
    "clubs": out_clubs,
}

os.makedirs(os.path.dirname(os.path.abspath(__file__)), exist_ok=True)
path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "laliga.json")
with io.open(path, "w", encoding="utf-8") as f:
    json.dump(data, f, ensure_ascii=False, indent=2)

for zh, n, t in report:
    flag = "  <-- 不足12" if t < 12 else ""
    print("%-10s 有号码 %2d 人 -> 取 %2d%s" % (zh, n, t, flag))
print("\nwritten:", path)
