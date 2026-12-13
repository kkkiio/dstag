///|
priv struct Sandbox(@json_process.Child)

///|
impl @codemode.VmChannel for Sandbox with fn send(self, data) {
  self.0.send(data)
}

///|
impl @codemode.VmChannel for Sandbox with fn recv(self) {
  self.0.recv()
}

///|
impl @codemode.VmChannel for Sandbox with fn close(self) {
  self.0.close()
}
