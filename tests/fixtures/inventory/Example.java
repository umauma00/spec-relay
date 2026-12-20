class Example {
  int run(int x) {
    if (x > 1) repository.save(x);
    cache.save(7);
    Files.writeString(file, "secret");
    return x > 0 ? x : 0;
  }
}
