class LoadSong{
	constructor(selectedSong, autoPlayEnabled, multiplayer, touchEnabled){
		this.selectedSong = selectedSong
		this.autoPlayEnabled = autoPlayEnabled
		this.multiplayer = multiplayer
		this.touchEnabled = touchEnabled
		var resolution = settings.getItem("resolution")
		this.imgScale = 1
		if(resolution === "medium"){
			this.imgScale = 0.75
		}else if(resolution === "low"){
			this.imgScale = 0.5
		}else if(resolution === "lowest"){
			this.imgScale = 0.25
		}

		loader.changePage("loadsong", true)
		var loadingText = document.getElementById("loading-text")
		loadingText.appendChild(document.createTextNode(strings.loading))
		loadingText.setAttribute("alt", strings.loading)
		if(multiplayer){
			var cancel = document.getElementById("p2-cancel-button")
			cancel.appendChild(document.createTextNode(strings.cancel))
			cancel.setAttribute("alt", strings.cancel)
		}
		// Loading session state. A session is created by every run() and is
		// invalidated by clean(), cancelLoad() or by a newer LoadSong run.
		this.cleaned = false
		this.cancelled = false
		this.cancelRequested = false
		this.sessionId = 0
		this.run()
		pageEvents.send("load-song", {
			selectedSong: selectedSong,
			autoPlayEnabled: autoPlayEnabled,
			multiplayer: multiplayer,
			touchEnabled: touchEnabled
		})
	}
	run(){
		// Monotonic session id shared by all LoadSong instances: starting a new
		// load (song switch) makes every previous run's captured session stale.
		LoadSong.sessionSeq = (LoadSong.sessionSeq || 0) + 1
		LoadSong.currentSessionId = LoadSong.sessionSeq
		this.sessionId = LoadSong.sessionSeq
		this.cleaned = false
		this.cancelled = false
		var session = this.sessionId
		var song = this.selectedSong
		var id = song.folder
		var songObj
		this.promises = []
		if(id !== "calibration"){
			assets.sounds["v_start"].play()
			assets.songs.forEach(song => {
				if(song.id === id){
					songObj = song
				}else{
					if(song.sound){
						song.sound.clean()
						delete song.sound
					}
					delete song.lyricsData
				}
			})
		}else{
			songObj = {
				music: "muted",
				custom: true
			}
		}
		this.songObj = songObj

		song.songBg = this.randInt(1, 5)
		song.songStage = this.randInt(1, 3)
		song.donBg = this.randInt(1, 6)

		if(song.songSkin && song.songSkin.name){
			var imgLoad = []
			for(var type in song.songSkin){
				var value = song.songSkin[type]
				if(["song", "stage", "don"].indexOf(type) !== -1 && value && value !== "none"){
					var filename = "bg_" + type + "_" + song.songSkin.name
					if(value === "static"){
						imgLoad.push({
							filename: filename,
							type: type
						})
					}else{
						imgLoad.push({
							filename: filename + "_a",
							type: type
						})
						imgLoad.push({
							filename: filename + "_b",
							type: type
						})
					}
					if(type === "don"){
						song.donBg = null
					}else if(type === "song"){
						song.songBg = null
					}else if(type === "stage"){
						song.songStage = null
					}
				}
			}
			var skinBase = gameConfig.assets_baseurl + "song_skins/"
			for(var i = 0; i < imgLoad.length; i++){
				let filename = imgLoad[i].filename
				let prefix = song.songSkin.prefix || ""
				if((prefix + filename) in assets.image){
					continue
				}
				let img = document.createElement("img")
				let force = imgLoad[i].type === "song" && this.touchEnabled
				if(!songObj.custom && (this.imgScale !== 1 || force)){
					img.crossOrigin = "Anonymous"
				}
				let promise = pageEvents.load(img)
				this.addPromise(promise.then(() => {
					if(!this.sessionValid(session)){
						return
					}
					return this.scaleImg(img, filename, prefix, force, session)
				}), songObj.custom ? filename + ".png" : skinBase + filename + ".png", session)
				if(songObj.custom){
					this.addPromise(song.songSkin[filename + ".png"].blob().then(blob => {
						if(!this.sessionValid(session)){
							return
						}
						img.src = URL.createObjectURL(blob)
					}), song.songSkin[filename + ".png"].url, session)
				}else{
					img.src = skinBase + filename + ".png"
				}
			}
		}
		this.loadSongBg(id, session)

		if(songObj.sound && songObj.sound.buffer){
			songObj.sound.gain = snd.musicGain
		}else if(songObj.music !== "muted"){
			this.addPromise(snd.musicGain.load(songObj.music).then(sound => {
				if(!this.sessionValid(session)){
					// Stale decode: never attach it to the song and release the
					// buffer so the old task leaves neither sound nor memory.
					this.discardSound(sound)
					return
				}
				songObj.sound = sound
			}), songObj.music.url, session)
		}
		var chart = songObj.chart
		if(chart && chart.separateDiff){
			var chartDiff = this.selectedSong.difficulty
			chart = chart[chartDiff]
		}
		if(chart){
			this.addPromise(chart.read(song.type === "tja" ? "sjis" : "").then(data => {
				if(!this.sessionValid(session)){
					return
				}
				this.songData = data.replace(/\0/g, "").split("\n")
			}), chart.url, session)
		}else{
			this.songData = ""
		}
		if(songObj.lyricsFile && !songObj.lyricsData && !this.multiplayer && (!this.touchEnabled || this.autoPlayEnabled) && settings.getItem("showLyrics")){
			this.addPromise(songObj.lyricsFile.read().then(data => {
				if(!this.sessionValid(session)){
					return
				}
				songObj.lyricsData = data
			}, () => {}), songObj.lyricsFile.url, session)
		}
		if(this.touchEnabled && !assets.image["touch_drum"]){
			let img = document.createElement("img")
			if(this.imgScale !== 1){
				img.crossOrigin = "Anonymous"
			}
			var url = gameConfig.assets_baseurl + "img/touch_drum.png"
			this.addPromise(pageEvents.load(img).then(() => {
				if(!this.sessionValid(session)){
					return
				}
				return this.scaleImg(img, "touch_drum", "", false, session)
			}), url, session)
			img.src = url
		}
		if(songObj.volume && songObj.volume !== 1){
			this.promises.push(new Promise(resolve => setTimeout(resolve, 500)))
		}
		Promise.all(this.promises).then(() => {
			if(this.sessionValid(session) && !this.error){
				this.setupMultiplayer()
			}
		})
	}
	// Whether the session captured by an async callback is still the active
	// load for this LoadSong instance and for the whole page.
	sessionValid(session){
		return !!session &&
			!this.cleaned &&
			!this.cancelled &&
			this.sessionId === session &&
			LoadSong.currentSessionId === session
	}
	discardSound(sound){
		if(sound && typeof sound.clean === "function"){
			try{
				sound.clean()
			}catch(e){}
		}
	}
	addPromise(promise, url, session){
		this.promises.push(promise.catch(response => {
			// A rejection from a superseded session is stale result data:
			// discard it so an old failure cannot open an error screen over
			// the new load.
			if(session != null && !this.sessionValid(session)){
				return Promise.resolve()
			}
			this.errorMsg(response, url, session)
			return Promise.resolve()
		}))
	}
	errorMsg(error, url, session){
		if(!this.error){
			if(url){
				error = (Array.isArray(error) ? error[0] + ": " : (error ? error + ": " : "")) + url
			}
			pageEvents.send("load-song-error", error)
			errorMessage(new Error(error).stack)
			var title = this.selectedSong.title
			if(title !== this.selectedSong.originalTitle){
				title += " (" + this.selectedSong.originalTitle + ")"
			}
			assets.sounds["v_start"].stop()
			var errorSession = session != null ? session : this.sessionId
			setTimeout(() => {
				// The load may have been superseded while the error dialog was
				// deferred; only return to the song select for this session.
				if(!this.sessionValid(errorSession)){
					return
				}
				this.clean()
				new SongSelect(false, false, this.touchEnabled, null, {
					name: "loadSongError",
					title: title,
					id: this.selectedSong.folder,
					error: error
				})
			}, 500)
		}
		this.error = true
	}
	loadSongBg(id, session){
		var filenames = []
		if(this.selectedSong.songBg !== null){
			filenames.push("bg_song_" + this.selectedSong.songBg)
		}
		if(this.selectedSong.donBg !== null){
			filenames.push("bg_don_" + this.selectedSong.donBg)
			if(this.multiplayer){
				filenames.push("bg_don2_" + this.selectedSong.donBg)
			}
		}
		if(this.selectedSong.songStage !== null){
			filenames.push("bg_stage_" + this.selectedSong.songStage)
		}
		for(var i = 0; i < filenames.length; i++){
			var filename = filenames[i]
			var stage = filename.startsWith("bg_stage_")
			for(var letter = 0; letter < (stage ? 1 : 2); letter++){
				let filenameAb = filenames[i] + (stage ? "" : (letter === 0 ? "a" : "b"))
				if(!(filenameAb in assets.image)){
					let img = document.createElement("img")
					let force = filenameAb.startsWith("bg_song_") && this.touchEnabled
					if(this.imgScale !== 1 || force){
						img.crossOrigin = "Anonymous"
					}
					var url = gameConfig.assets_baseurl + "img/" + filenameAb + ".png"
					this.addPromise(pageEvents.load(img).then(() => {
						if(!this.sessionValid(session)){
							return
						}
						return this.scaleImg(img, filenameAb, "", force, session)
					}), url, session)
					img.src = url
				}
			}
		}
	}
	scaleImg(img, filename, prefix, force, session){
		return new Promise((resolve, reject) => {
			var scale = this.imgScale
			if(force && scale > 0.5){
				scale = 0.5
			}
			if(scale !== 1){
				var canvas = document.createElement("canvas")
				var w = Math.floor(img.width * scale)
				var h = Math.floor(img.height * scale)
				canvas.width = w
				canvas.height = h
				var ctx = canvas.getContext("2d")
				ctx.drawImage(img, 0, 0, w, h)
				var saveScaled = url => {
					let img2 = document.createElement("img")
					pageEvents.load(img2).then(() => {
						if(this.sessionValid(session)){
							assets.image[prefix + filename] = img2
						}
						resolve()
					}, reject)
					img2.src = url
				}
				if("toBlob" in canvas){
					canvas.toBlob(blob => {
						saveScaled(URL.createObjectURL(blob))
					})
				}else{
					saveScaled(canvas.toDataURL())
				}
			}else{
				if(this.sessionValid(session)){
					assets.image[prefix + filename] = img
				}
				resolve()
			}
		})
	}
	randInt(min, max){
		return Math.floor(Math.random() * (max - min + 1)) + min
	}
	setupMultiplayer(){
		var song = this.selectedSong
		var session = this.sessionId

		if(this.multiplayer){
			var loadingText = document.getElementsByClassName("loading-text")[0]
			loadingText.firstChild.data = strings.waitingForP2
			loadingText.setAttribute("alt", strings.waitingForP2)

			this.cancelButton = document.getElementById("p2-cancel-button")
			this.cancelButton.style.display = "inline-block"
			pageEvents.add(this.cancelButton, ["mousedown", "touchstart"], this.cancelLoad.bind(this))

			this.song2Data = this.songData
			this.selectedSong2 = song
			pageEvents.add(p2, "message", event => {
				// After cancel/clean/switch the waiting session is dead: late
				// gameload/gamestart messages must never start a game.
				if((event.type === "gameload" || event.type === "gamestart") && !this.sessionValid(session)){
					return
				}
				if(event.type === "gameload"){
					this.cancelButton.style.display = ""

					if(event.value.diff === song.difficulty){
						this.startMultiplayer()
					}else{
						this.selectedSong2 = {}
						for(var i in this.selectedSong){
							this.selectedSong2[i] = this.selectedSong[i]
						}
						this.selectedSong2.difficulty = event.value.diff
						var chart = this.songObj.chart
						var chartDiff = this.selectedSong2.difficulty
						if(song.type === "tja" || !chart || !chart.separateDiff || !chart[chartDiff]){
							this.startMultiplayer()
						}else{
							chart[chartDiff].read(song.type === "tja" ? "sjis" : "").then(data => {
								if(!this.sessionValid(session)){
									return
								}
								this.song2Data = data.replace(/\0/g, "").split("\n")
							}, () => {}).then(() => {
								if(!this.sessionValid(session)){
									return
								}
								this.startMultiplayer()
							})
						}
					}
				}else if(event.type === "gamestart"){
					this.clean()
					p2.clearMessage("songsel")
					var taikoGame1 = new Controller(song, this.songData, false, 1, this.touchEnabled)
					var taikoGame2 = new Controller(this.selectedSong2, this.song2Data, true, 2, this.touchEnabled)
					taikoGame1.run(taikoGame2)
					pageEvents.send("load-song-player2", this.selectedSong2)
				}else if(event.type === "left" || event.type === "gameend"){
					this.clean()
					new SongSelect(false, false, this.touchEnabled)
				}
			})
			p2.send("join", {
				id: song.folder,
				diff: song.difficulty,
				name: account.loggedIn ? account.displayName : null,
				don: account.loggedIn ? account.don : null
			})
		}else{
			this.clean()
			var taikoGame = new Controller(song, this.songData, this.autoPlayEnabled, false, this.touchEnabled)
			taikoGame.run()
		}
	}
	startMultiplayer(repeat){
		if(!this.sessionValid(this.sessionId)){
			return
		}
		if(document.hasFocus()){
			p2.send("gamestart")
		}else{
			if(!repeat){
				assets.sounds["v_sanka"].play()
				pageEvents.send("load-song-unfocused")
			}
			setTimeout(() => {
				if(!this.sessionValid(this.sessionId)){
					return
				}
				this.startMultiplayer(true)
			}, 100)
		}
	}
	cancelLoad(event){
		if(event.type === "mousedown"){
			if(event.which !== 1){
				return
			}
		}else{
			event.preventDefault()
		}
		// Ignore repeated activation; the session is invalidated once.
		if(this.cancelRequested || !this.sessionValid(this.sessionId)){
			return
		}
		this.cancelRequested = true
		// Invalidate the waiting session immediately so gameload/gamestart
		// arriving after "leave" are dropped by the message handler.
		this.cancelled = true
		this.sessionId = null
		p2.send("leave")
		assets.sounds["se_don"].play()
		if(assets.sounds["v_start"] && typeof assets.sounds["v_start"].stop === "function"){
			assets.sounds["v_start"].stop()
		}
		this.cancelButton.style.pointerEvents = "none"
		pageEvents.send("load-song-cancel")
	}
	clean(){
		// Invalidate the current session first: every pending callback that
		// captured an id will now fail sessionValid() and discard its result.
		this.cleaned = true
		this.cancelled = true
		this.sessionId = null
		// Stop the load voice cue if it is still sounding.
		if(assets.sounds["v_start"] && typeof assets.sounds["v_start"].stop === "function"){
			assets.sounds["v_start"].stop()
		}
		delete this.promises
		delete this.songObj
		pageEvents.remove(p2, "message")
		if(this.cancelButton){
			pageEvents.remove(this.cancelButton, ["mousedown", "touchstart"])
			delete this.cancelButton
		}
	}
}
