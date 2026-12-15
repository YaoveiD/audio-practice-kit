self.sampleRate = 44100;
self.currentTime = 0;
let Processor;
self.AudioWorkletProcessor = class {
  constructor() {
    this.port = { postMessage() {} };
  }
};
self.registerProcessor = (_, ctor) => {
  Processor = ctor;
};
