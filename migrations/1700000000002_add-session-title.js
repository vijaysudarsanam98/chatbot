exports.up = (pgm) => {
  pgm.addColumn('sessions', {
    title: { type: 'text' },
  });
};

exports.down = (pgm) => {
  pgm.dropColumn('sessions', 'title');
};
