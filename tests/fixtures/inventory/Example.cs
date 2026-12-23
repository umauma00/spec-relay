class Example {
  async Task Run(bool active) {
    if (active) await db?.SaveChangesAsync();
    var n = active ? 1 : 0;
  }
}
